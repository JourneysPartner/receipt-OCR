"""実行の止め（仕様 4.3・4.4・4.5）のテスト rl01〜rl20。

Sheets・Drive・OCR・AI はすべて偽物。値は架空のものだけを使う。
時計は差し替え、実際には待たない。
"""

import ast
import logging
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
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
from src.models import CustomerRow, ReceiptDetails
from src.processing.manager import ProcessingManager
from src.sheets.client import CashbookClient
from src.sheets.run_lock import (
    RUN_LOCK_HEADERS,
    CashbookBusyError,
    RunLock,
    RunLockHeaderError,
    RunLockLostError,
)
from tests.test_manager_group import LOCK_TITLE, FakeSheets, _client, _log_row, _split_range
from tests.test_manager_parallel import (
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

JST = timezone(timedelta(hours=9))
NOW = datetime(2026, 1, 2, 10, 0, tzinfo=JST)


class Clock:
    def __init__(self, value: float = 1000.0):
        self.value = value

    def __call__(self) -> float:
        return self.value

    def advance(self, seconds: float) -> None:
        self.value += seconds


def _advancing_corrector(clock: Clock, seconds: float = 61.0):
    """補正のたびに時計を進める（合図の 60 秒の抑制にかからないようにする）。"""
    corrector = _corrector()
    apply = corrector.apply.side_effect

    def advance(item):
        clock.advance(seconds)
        return apply(item)

    corrector.apply.side_effect = advance
    return corrector


class EventSheets(FakeSheets):
    """名乗りの書き込みと出納帳の書き込みを、1 本の順の記録にする偽物。"""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.events: list[str] = []

    def _record_event(self, title: str) -> None:
        self.events.append("lock" if title == LOCK_TITLE else "cashbook")

    def append(self, **kwargs):
        self._record_event(_split_range(kwargs["range"])[0])
        return super().append(**kwargs)

    def update(self, **kwargs):
        self._record_event(_split_range(kwargs["range"])[0])
        return super().update(**kwargs)

    def batchUpdate(self, **kwargs):  # noqa: N802 - Google Sheets API の名前
        body = kwargs["body"]
        if "data" in body:
            titles = {_split_range(item["range"])[0] for item in body["data"]}
            self.events.append("lock" if titles == {LOCK_TITLE} else "cashbook")
        else:
            requests = body["requests"]
            is_lock = any(
                item.get("addSheet", {}).get("properties", {}).get("title") == LOCK_TITLE
                for item in requests
            )
            self.events.append("lock" if is_lock else "cashbook")
        return super().batchUpdate(**kwargs)

    def event_groups(self) -> list[str]:
        """続いた出納帳の書き込みを 1 つにまとめた、順の記録。"""
        groups: list[str] = []
        for event in self.events:
            if event == "cashbook" and groups and groups[-1] == "cashbook":
                continue
            groups.append(event)
        return groups


class FakeLockCashbook:
    """実行状況タブだけを持つ出納帳の偽物。"""

    def __init__(self, rows: list[list] | None = None):
        self.rows: list[list] = [list(RUN_LOCK_HEADERS)]
        for row in rows or []:
            self.rows.append(list(row))
        self.appends = 0
        self.update_attempts = 0
        self.updates: list[dict] = []
        self.fail_append: Exception | None = None
        self.fail_after_append: Exception | None = None
        self.fail_update: Exception | None = None
        self.after_append = None
        self.reads = 0

    def read_lock_rows(self) -> list[list]:
        self.reads += 1
        return [list(row) for row in self.rows]

    def append_lock_row(self, values) -> int:
        self.appends += 1
        if self.fail_append is not None:
            raise self.fail_append
        self.rows.append(list(values))
        if self.after_append is not None:
            self.after_append(self)
        if self.fail_after_append is not None:
            raise self.fail_after_append
        return len(self.rows)

    def update_lock_row(
        self,
        row_number: int,
        *,
        heartbeat_at: str,
        state=None,
        summary=None,
        finished_at=None,
    ) -> None:
        self.update_attempts += 1
        if self.fail_update is not None:
            raise self.fail_update
        self.updates.append(
            {
                "row": row_number,
                "heartbeat_at": heartbeat_at,
                "state": state,
                "summary": summary,
                "finished_at": finished_at,
            }
        )
        row = self.rows[row_number - 1]
        while len(row) < 8:
            row.append("")
        row[4] = heartbeat_at
        if state is not None:
            row[5] = state
        if summary is not None:
            row[6] = summary
        if finished_at is not None:
            row[7] = finished_at


def _lock(cb, *, execution: str = "exec-a", request_id: str = "", clock=None, now=None) -> RunLock:
    return RunLock(
        cb,
        execution,
        request_id,
        now=now or (lambda: NOW),
        monotonic=clock or Clock(),
    )


def _row(
    claim: str,
    execution: str,
    *,
    state: str = "running",
    heartbeat: str | None = None,
    started: str | None = None,
    request_id: str = "",
) -> list:
    return [
        claim,
        execution,
        request_id,
        started if started is not None else NOW.isoformat(),
        heartbeat if heartbeat is not None else NOW.isoformat(),
        state,
        "",
        "",
    ]


# ── 設定の偽物（既存のテストの作りに合わせる） ────────────────────
class _Master:
    def __init__(self, customers: list[CustomerRow]):
        self.customers = list(customers)
        self.calls: list[tuple] = []

    def read_customer_rows(self) -> list[CustomerRow]:
        return list(self.customers)

    def update_customer_status(self, row: int, status: str, now: str) -> None:
        self.calls.append(("update_customer_status", row, status, now))


class _FailingDrive:
    def __init__(self, error: Exception):
        self.error = error
        self.downloads: list[str] = []

    def list_files(self, folder_id: str):
        raise self.error

    def download_file(self, file):
        self.downloads.append(file.file_id)
        raise AssertionError("ここへ来てはいけない")


class _AdvancingDrive:
    """list_files で時計を進める（次の合図の直前に 10 分が過ぎた状態を作る）。"""

    def __init__(self, clock: Clock, files: list):
        self.clock = clock
        self.files = list(files)
        self.downloads: list[str] = []

    def list_files(self, folder_id: str):
        self.clock.advance(601)
        return list(self.files)

    def download_file(self, file):
        self.downloads.append(file.file_id)
        return file


def _config(
    *,
    execution: str = "exec-a",
    request_id: str = "",
    dry_run: bool = False,
    group: int = 1,
    workers: int = 1,
) -> AppConfig:
    return AppConfig(
        master=MasterConfig(spreadsheet_id="sample-master"),
        template=TemplateConfig(),
        drive=DriveConfig(),
        sheets=SheetsConfig(),
        ocr=OcrConfig(),
        ai=AiConfig(flow="dual", second_reader_model="gemini-3.8-flash"),
        dry_run=dry_run,
        runtime=RuntimeConfig(
            execution_name=execution,
            run_request_id=request_id,
        ),
        read_workers=workers,
        write_group_files=group,
    )


def _manager(
    config: AppConfig,
    scenario: Scenario,
    fake: FakeSheets,
    *,
    master=None,
    drive=None,
    corrector=None,
) -> tuple[ProcessingManager, CashbookClient]:
    manager = ProcessingManager(
        config=config,
        drive=drive or ScenarioDrive(scenario, main=True, files=scenario.files),
        master=master or _Master([_customer()]),
        ocr=ScenarioOcr(scenario, main=True),
        ai=ScenarioAi(scenario, main=True),
        corrector=corrector or _corrector(),
        second_ai=ScenarioSecond(scenario, main=True),
        read_resources_factory=_make_factory(scenario),
    )
    return manager, _client(fake)


def _run_with_lock(
    monkeypatch,
    config: AppConfig,
    scenario: Scenario,
    fake: FakeSheets,
    clock,
    *,
    corrector=None,
    drive=None,
) -> tuple[ProcessingManager, CashbookClient]:
    """名乗りの時計を `clock` にした manager を返す（CashbookClient も差し替える）。"""
    manager, cb = _manager(config, scenario, fake, drive=drive, corrector=corrector)
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)

    def factory(cashbook, execution, request_id):
        return RunLock(cashbook, execution, request_id, now=lambda: NOW, monotonic=clock)

    monkeypatch.setattr(manager_module, "RunLock", factory)
    return manager, cb


def _one_file(file_id: str = "f1", day: str = "2031-01-02") -> tuple[list, dict]:
    files = [_file(file_id, f"{file_id}.jpg")]
    item = _item(day, 1200)
    return files, {file_id: Script(image_items=[item], text_items=[item])}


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


# ── rl01〜rl07: 名乗り ────────────────────────────────────
def test_rl01_a_live_claim_above_yields_and_writes_nothing(monkeypatch):
    """C1: 上の生きている名乗りには 1 マスも書かず、rename もせず、yielded で譲る。"""
    now = datetime.now(JST)
    live = _row(
        "claim-first",
        "exec-first",
        started=(now - timedelta(minutes=2)).isoformat(),
        heartbeat=(now - timedelta(minutes=1)).isoformat(),
    )
    fake = FakeSheets(seeded_lock=[live])
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    master = _Master([_customer()])
    manager, cb = _manager(_config(execution="exec-later"), scenario, fake, master=master)
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)
    before = {
        title: [list(row) for row in fake.tabs[title]]
        for title in ("入力用", "処理管理", "AI詳細ログ")
    }

    summary = manager.run()

    assert summary["error_customers"] == 1
    assert fake.write_requests() == []
    assert {title: fake.tabs[title] for title in before} == before
    assert manager._drive.writes() == []
    assert [row[5] for row in fake.tabs["実行状況"][1:]] == ["running", "yielded"]
    # 4.3 の 2 で許されるマスターの書き込み（エラー 1 回）だけ
    assert [call[2] for call in master.calls] == ["エラー: 他の実行が記帳中"]


def test_rl02_a_claim_older_than_twenty_minutes_does_not_block():
    """C2: 最後の合図から 20 分を過ぎた名乗りは無効。"""
    stale = _row(
        "claim-stale",
        "exec-first",
        started=(NOW - timedelta(minutes=25)).isoformat(),
        heartbeat=(NOW - timedelta(minutes=21)).isoformat(),
    )
    cb = FakeLockCashbook([stale])
    lock = _lock(cb, execution="exec-later")

    lock.acquire()

    assert cb.appends == 1
    assert cb.rows[2][5] == "running"
    assert cb.updates == []


def test_rl03_the_same_execution_takes_over_its_own_row():
    """Cloud Run の再試行: 同じ execution の生きている行は引き継ぐ（追記しない）。"""
    existing = _row(
        "claim-before-retry",
        "exec-a",
        started=(NOW - timedelta(minutes=3)).isoformat(),
        heartbeat=(NOW - timedelta(minutes=1)).isoformat(),
        request_id="old-request",
    )
    cb = FakeLockCashbook([existing])
    lock = _lock(cb, execution="exec-a")

    lock.acquire()

    assert cb.appends == 0
    assert len(cb.rows) == 2
    assert cb.rows[1][0] == "claim-before-retry"
    assert len(cb.updates) == 1
    assert cb.updates[0]["row"] == 2
    assert cb.updates[0]["state"] is None

    # 前の試行の行が、上の生きている名乗りより下にあるなら譲る（C1）
    rival = _row("claim-rival", "exec-rival")
    own = _row("claim-before-retry", "exec-a")
    busy = FakeLockCashbook([rival, own])
    with pytest.raises(CashbookBusyError):
        _lock(busy, execution="exec-a").acquire()
    assert busy.rows[2][5] == "yielded"


def test_rl04_an_ambiguous_append_is_resolved_by_rereading_the_claim():
    """追記のあいまいな失敗は、読み直して自分の claimId を拾う（送り直さない）。"""
    cb = FakeLockCashbook()
    cb.fail_after_append = TimeoutError("返事が来ない")
    lock = _lock(cb)

    lock.acquire()

    assert cb.appends == 1
    assert len(cb.rows) == 2
    assert cb.rows[1][0] == lock._claim_id

    # あいまいな追記でも、読み直したときに上の生きている名乗りがあれば譲る
    busy = FakeLockCashbook()
    rival = _row("claim-rival", "exec-rival")
    busy.after_append = lambda fake: fake.rows.insert(1, list(rival))
    busy.fail_after_append = TimeoutError("返事が来ない")
    with pytest.raises(CashbookBusyError):
        _lock(busy, execution="exec-later").acquire()
    assert busy.rows[2][5] == "yielded"


def test_rl05_an_ambiguous_append_without_a_claim_is_not_resent():
    """書けていなければ、読み直しても無いので例外。追記は 1 回だけ。"""
    cb = FakeLockCashbook()
    cb.fail_append = TimeoutError("返事が来ない")
    lock = _lock(cb)

    with pytest.raises(TimeoutError):
        lock.acquire()

    assert cb.appends == 1
    assert len(cb.rows) == 1


def test_rl06_of_two_appends_the_upper_row_wins():
    """同時に追記した 2 つは上の行が勝つ。"""
    # 相手が上（行 2）: 負ける
    upper = FakeLockCashbook()
    rival = _row("claim-rival", "exec-rival")
    upper.after_append = lambda fake: fake.rows.insert(1, list(rival))
    with pytest.raises(CashbookBusyError):
        _lock(upper, execution="exec-later").acquire()
    assert [row[5] for row in upper.rows[1:]] == ["running", "yielded"]

    # 相手が下（行 3）: 勝つ
    lower = FakeLockCashbook()
    lower.after_append = lambda fake: fake.rows.append(list(rival))
    _lock(lower, execution="exec-later").acquire()
    assert [row[5] for row in lower.rows[1:]] == ["running", "running"]


def test_rl07_finish_never_raises():
    cb = FakeLockCashbook()
    lock = _lock(cb)
    lock.acquire()
    cb.fail_update = RuntimeError("書けない")

    lock.finish("done", "成功1")


# ── rl08〜rl15: 見出し・合図・失う ─────────────────────────
def test_rl08_a_different_header_stops_without_writing():
    fake = FakeSheets(seeded_lock=[])
    fake.tabs["実行状況"][0][0] = "別の見出し"
    cb = _client(fake)

    with pytest.raises(RunLockHeaderError):
        cb.ensure_log_sheets_exist()

    assert fake.write_requests() == []
    assert [entry["kind"] for entry in fake.lock_requests] == ["read"]


def test_rl09_validate_makes_zero_lock_calls(monkeypatch):
    """validate（dry_run）は名乗らない。"""
    lock_class = MagicMock()
    monkeypatch.setattr(manager_module, "RunLock", lock_class)
    fake = FakeSheets()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    manager, cb = _manager(_config(dry_run=True), scenario, fake)
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)

    manager._process_customer(_customer())

    lock_class.assert_not_called()
    assert fake.lock_requests == []


def test_rl10_heartbeat_writes_at_most_once_per_sixty_seconds():
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()

    clock.advance(30)
    lock.heartbeat()
    assert cb.updates == []

    clock.advance(31)
    lock.heartbeat()
    assert len(cb.updates) == 1


def test_rl11_an_exception_writes_error(monkeypatch):
    scenario = Scenario([], {})
    manager, cb = _manager(
        _config(),
        scenario,
        FakeSheets(),
        drive=_FailingDrive(RuntimeError("見本の失敗")),
    )
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)

    with pytest.raises(RuntimeError):
        manager._process_customer(_customer())

    row = cb._sheets.tabs["実行状況"][1]
    assert row[5] == "error"
    assert row[6] == "RuntimeError"


def test_rl12_no_heartbeat_for_ten_minutes_stops_before_the_next_write(monkeypatch):
    clock = Clock()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    drive = _AdvancingDrive(clock, files)
    manager, cb = _manager(_config(), scenario, FakeSheets(), drive=drive)
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)

    def factory(cashbook, execution, request_id):
        return RunLock(cashbook, execution, request_id, now=lambda: NOW, monotonic=clock)

    monkeypatch.setattr(manager_module, "RunLock", factory)

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert drive.downloads == []
    assert cb._sheets.tabs["実行状況"][1][5] == "error"


def test_rl13_a_row_that_is_not_running_stops():
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()
    cb.rows[1][5] = "done"

    clock.advance(61)
    with pytest.raises(RunLockLostError):
        lock.heartbeat()


def test_rl14_one_failed_heartbeat_does_not_stop():
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()
    cb.fail_update = RuntimeError("一度だけ失敗")

    clock.advance(61)
    lock.heartbeat()
    assert cb.update_attempts == 1
    assert cb.updates == []

    cb.fail_update = None
    clock.advance(61)
    lock.heartbeat()
    assert cb.update_attempts == 2
    assert len(cb.updates) == 1


def test_rl15_a_different_header_stops_even_when_not_writing():
    fake = FakeSheets(seeded_lock=[])
    fake.tabs["実行状況"][0][7] = "別の見出し"
    cb = _client(fake)

    with pytest.raises(RunLockHeaderError):
        cb.ensure_log_sheets_exist(write=False)

    assert fake.write_requests() == []
    assert [entry["kind"] for entry in fake.lock_requests] == ["read"]


# ── rl16〜rl20: 細部 ─────────────────────────────────────
def test_rl16_a_running_row_with_unreadable_times_counts_as_live():
    unknown = _row("claim-unknown", "exec-other", heartbeat="", started="読めない")
    cb = FakeLockCashbook([unknown])

    with pytest.raises(CashbookBusyError):
        _lock(cb, execution="exec-later").acquire()

    assert cb.rows[2][5] == "yielded"


def test_rl17_the_early_no_receipts_return_writes_done(monkeypatch):
    manager, cb = _manager(_config(), Scenario([], {}), FakeSheets())
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)

    result = manager._process_customer(_customer())

    assert result.total_processed == 0
    row = cb._sheets.tabs["実行状況"][1]
    assert row[5] == "done"
    assert row[6] == "完了（対象なし）"


def test_rl18_the_claim_row_has_the_eight_columns_and_is_appended_raw():
    cb = FakeLockCashbook()
    lock = _lock(cb, execution="exec-a", request_id="request-1")
    lock.acquire()

    row = cb.rows[1]
    assert len(row) == 8
    assert row[0] == lock._claim_id
    assert row[1] == "exec-a"
    assert row[2] == "request-1"
    assert row[3] == NOW.isoformat()
    assert row[4] == NOW.isoformat()
    assert row[5] == "running"
    assert row[6] == ""
    assert row[7] == ""

    client = CashbookClient.__new__(CashbookClient)
    client._config = SheetsConfig()
    client._spreadsheet_id = "dummy"
    client._sheet_id_cache = {}
    client._account_code_cache = {}
    client._reservation_rows = {}
    client._sleep = MagicMock()
    client._sheets = MagicMock()

    client.append_lock_row(row)

    kwargs = client._sheets.values.return_value.append.call_args.kwargs
    assert kwargs["range"] == "'実行状況'!A:H"
    assert kwargs["valueInputOption"] == "RAW"
    assert kwargs["insertDataOption"] == "INSERT_ROWS"
    assert kwargs["body"]["values"] == [row]


def test_rl19_finish_writes_the_state_summary_and_time_but_not_a_to_d():
    cb = FakeLockCashbook()
    lock = _lock(cb)
    lock.acquire()
    before = list(cb.rows[1][:4])

    lock.finish("done", "成功1")

    row = cb.rows[1]
    assert row[:4] == before
    assert row[4] == NOW.isoformat()
    assert row[5] == "done"
    assert row[6] == "成功1"
    assert row[7] == NOW.isoformat()


def test_rl20_ids_keys_and_receipt_content_are_not_written_or_logged():
    folder = "folder-SECRET-12345"
    cashbook = "cashbook-SECRET-6789"
    receipt = "RECEIPT-SECRET"
    cb = FakeLockCashbook()
    cb.fail_update = RuntimeError(f"{folder} {cashbook} {receipt}")
    clock = Clock()
    lock = _lock(cb, clock=clock)

    with _CaptureLogs() as records:
        lock.acquire()
        clock.advance(61)
        lock.heartbeat()
        lock.finish("error", "RuntimeError")

    messages = [record.getMessage() for record in records]
    assert messages
    for text in (folder, cashbook, receipt):
        assert all(text not in message for message in messages)
        assert all(text not in str(cell) for row in cb.rows for cell in row)
    for message in messages:
        assert "RuntimeError" in message


# ── rl21〜rl30: 監査の直し（仕様 4.6） ─────────────────────
_CLIENT_PATH = Path(__file__).resolve().parents[1] / "src" / "sheets" / "client.py"

# `CashbookClient` の中で書く要求を出してよい関数（仕様 4.7 の 3）。
# 名乗りのタブ・ensure_* とその下請けだけ。
_WRITE_REQUEST_ALLOWED = {
    "_ensure_lock_sheet",
    "append_lock_row",
    "update_lock_row",
    "_ensure_process_log_sheet",
    "_ensure_sheet",
}

# 確かめつきの公開メソッドと、その下請け（すべて最初に self._guard_write()）。
_WRITE_REQUEST_GUARDED = {
    "reserve_rows_group",
    "update_reservation_status",
    "update_reservation_statuses",
    "cleanup_stale_reservations",
    "recover_stale_written",
    "copy_formulas_to_row",
    "copy_formulas_to_rows",
    "write_cashbook_row",
    "write_manual_entry_row",
    "write_rows_and_mark_written",
    "append_process_record",
    "append_process_records",
    "append_ai_log",
    "append_ai_logs",
}


def _is_sheets_call(node: ast.AST) -> bool:
    """`self._sheets...` を根にした呼び出しか。"""
    while True:
        if isinstance(node, ast.Call):
            node = node.func
        elif isinstance(node, ast.Attribute):
            if node.attr == "_sheets":
                return True
            node = node.value
        else:
            return False


def _client_functions() -> dict[str, ast.FunctionDef]:
    """`CashbookClient` の中の関数を、名前で引けるようにする。"""
    tree = ast.parse(_CLIENT_PATH.read_text(encoding="utf-8"))
    cls = next(
        node
        for node in tree.body
        if isinstance(node, ast.ClassDef) and node.name == "CashbookClient"
    )
    return {node.name: node for node in cls.body if isinstance(node, ast.FunctionDef)}


def _write_request_functions() -> dict[str, ast.FunctionDef]:
    """`CashbookClient` の中で、書く要求を出す関数を AST で全部拾う。"""
    found: dict[str, ast.FunctionDef] = {}
    for name, node in _client_functions().items():
        for inner in ast.walk(node):
            if not isinstance(inner, ast.Call):
                continue
            func = inner.func
            if not isinstance(func, ast.Attribute):
                continue
            if func.attr not in ("update", "append", "batchUpdate"):
                continue
            if _is_sheets_call(func.value):
                found[name] = node
                break
    return found


def _first_statement(node: ast.FunctionDef) -> ast.stmt:
    """docstring を飛ばした最初の文。"""
    body = node.body
    if (
        body
        and isinstance(body[0], ast.Expr)
        and isinstance(body[0].value, ast.Constant)
        and isinstance(body[0].value.value, str)
    ):
        body = body[1:]
    return body[0]


def _calls_guard_write(node: ast.AST) -> bool:
    """`self._guard_write()` をどこかで呼んでいるか。"""
    for inner in ast.walk(node):
        if not isinstance(inner, ast.Call):
            continue
        func = inner.func
        if isinstance(func, ast.Attribute) and func.attr == "_guard_write":
            return True
    return False


def test_rl21_every_write_entry_checks_the_guard_first():
    """書く入口はすべて、最初に確かめを呼ぶ（仕様 4.6 の 1・4.7 の 3）。"""
    found = _write_request_functions()
    assert set(found) == _WRITE_REQUEST_ALLOWED | _WRITE_REQUEST_GUARDED

    for name in sorted(_WRITE_REQUEST_GUARDED):
        first = _first_statement(found[name])
        assert isinstance(first, ast.Expr)
        call = first.value
        assert isinstance(call, ast.Call), name
        assert isinstance(call.func, ast.Attribute), name
        assert isinstance(call.func.value, ast.Name), name
        assert call.func.value.id == "self", name
        assert call.func.attr == "_guard_write", name
        assert call.args == [] and call.keywords == [], name

    # 名乗りのタブの 3 つと ensure_log_sheets_exist は確かめを呼ばない
    # （仕様 4.6 の 1・4.8 の 4）。
    for name in _WRITE_REQUEST_ALLOWED:
        assert name in found
    functions = _client_functions()
    for name in sorted(_WRITE_REQUEST_ALLOWED | {"ensure_log_sheets_exist"}):
        assert not _calls_guard_write(functions[name]), name


def test_rl22_a_late_heartbeat_never_revives_the_claim():
    """10 分を過ぎた合図は書かずに止まる（`ensure_valid` も API を呼ばない）。"""
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()
    reads = cb.reads

    # 10 分ちょうどはまだ生きている（> で判定）。
    clock.advance(600)
    lock.ensure_valid()
    assert cb.reads == reads  # API を呼ばない

    clock.advance(1)
    with pytest.raises(RunLockLostError):
        lock.ensure_valid()
    assert cb.reads == reads
    with pytest.raises(RunLockLostError):
        lock.heartbeat()
    assert cb.updates == []

    # 名乗っていない・終わっているときも止める（fail-closed）。
    never = _lock(FakeLockCashbook(), clock=Clock())
    with pytest.raises(RunLockLostError):
        never.ensure_valid()
    done = _lock(FakeLockCashbook(), clock=Clock())
    done.acquire()
    done.finish("done", "完了（対象なし）")
    with pytest.raises(RunLockLostError):
        done.ensure_valid()


def test_rl23_a_serial_stall_writes_nothing_and_renames_nothing(monkeypatch):
    """直列: 10 分を超えて止まった後は、出納帳にも Drive にも書かない。"""
    clock = Clock()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(
        monkeypatch,
        _config(),
        scenario,
        fake,
        clock,
        corrector=_advancing_corrector(clock, 601),
    )

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert fake.write_requests() == []
    assert manager._drive.writes() == []
    row = cb._sheets.tabs["実行状況"][1]
    assert row[5] == "error"
    assert row[6] == "RunLockLostError"


def test_rl24_a_parallel_stall_writes_nothing_and_renames_nothing(monkeypatch):
    """並行（まとめなし）: 10 分を超えて止まった後は 0 書き込み・0 rename。"""
    clock = Clock()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(
        monkeypatch,
        _config(workers=2, group=1),
        scenario,
        fake,
        clock,
        corrector=_advancing_corrector(clock, 601),
    )

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert fake.write_requests() == []
    assert manager._drive.writes() == []
    assert cb._sheets.tabs["実行状況"][1][5] == "error"


def test_rl25_a_grouped_stall_writes_nothing_and_renames_nothing(monkeypatch):
    """まとめ（2 本）: 10 分を超えて止まった後は 0 書き込み・0 rename。"""
    clock = Clock()
    files = [_file("f1", "f1.jpg"), _file("f2", "f2.jpg")]
    items = [_item("2031-01-02", 1200), _item("2031-01-09", 900)]
    scripts = {
        "f1": Script(image_items=[items[0]], text_items=[items[0]]),
        "f2": Script(image_items=[items[1]], text_items=[items[1]]),
    }
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(
        monkeypatch,
        _config(workers=2, group=2),
        scenario,
        fake,
        clock,
        corrector=_advancing_corrector(clock, 601),
    )

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert fake.write_requests() == []
    assert manager._drive.writes() == []
    assert cb._sheets.tabs["実行状況"][1][5] == "error"


def _two_files() -> tuple[list, dict]:
    files = [_file("f1", "f1.jpg"), _file("f2", "f2.jpg")]
    first = _item("2031-01-02", 1200)
    second = _item("2031-01-09", 900)
    scripts = {
        "f1": Script(image_items=[first], text_items=[first]),
        "f2": Script(image_items=[second], text_items=[second]),
    }
    return files, scripts


def _clocked_two_files(clock: Clock) -> tuple[list, dict]:
    """2 つの読みを先に終わらせてから時計を 61 秒ずつ進める。

    合図が毎回書かれ、書き込みの途中で時計が動かない（順の記録を決まったものにする）。
    """
    files, scripts = _two_files()
    both_ready = threading.Event()

    def first_download() -> None:
        if not both_ready.wait(timeout=5):
            raise TimeoutError("2 本目の読みが始まらなかった")
        clock.advance(61)

    def second_download() -> None:
        clock.advance(61)
        both_ready.set()

    scripts["f1"].download_hook = first_download
    scripts["f2"].download_hook = second_download
    return files, scripts


def test_rl26_parallel_heartbeats_and_writes_are_in_one_order(monkeypatch):
    """並行（まとめなし）: 合図と書き込みの順を 1 本の記録で確かめる。"""
    clock = Clock()
    files, scripts = _clocked_two_files(clock)
    scenario = Scenario(files, scripts)
    fake = EventSheets(seeded_lock=[])
    manager, _cb = _run_with_lock(
        monkeypatch,
        _config(workers=2, group=1),
        scenario,
        fake,
        clock,
        corrector=_advancing_corrector(clock),
    )

    result = manager._process_customer(_customer())

    assert result.success == 2
    assert fake.event_groups() == [
        "lock",  # 名乗り（追記）
        "lock",  # 1 本目の合図（ファイルの直前）
        "lock",  # 1 本目の書きの入口の合図（仕様 4.7 の 1）
        "cashbook",
        "lock",  # 2 本目の書きの入口の合図（同じ 60 秒の中ならファイルの直前は省く）
        "cashbook",
        "lock",  # 終わり
    ]


def test_rl27_grouped_heartbeats_and_writes_are_in_one_order(monkeypatch):
    """まとめ（2 本）: 合図と書き込みの順を 1 本の記録で確かめる。"""
    clock = Clock()
    files, scripts = _clocked_two_files(clock)
    scenario = Scenario(files, scripts)
    fake = EventSheets(seeded_lock=[])
    manager, _cb = _run_with_lock(
        monkeypatch,
        _config(workers=2, group=2),
        scenario,
        fake,
        clock,
        corrector=_advancing_corrector(clock),
    )

    result = manager._process_customer(_customer())

    assert result.success == 2
    assert fake.event_groups() == [
        "lock",  # 名乗り（追記）
        "lock",  # 1 本目の合図
        "lock",  # 2 本目の合図
        "lock",  # まとめる直前の合図
        "cashbook",
        "lock",  # 終わり
    ]


def test_rl28_an_old_row_of_the_same_execution_is_superseded():
    """引き継ぎは 10 分以内の行だけ。古い行は閉じて、ふつうに追記する。"""
    old = _row(
        "claim-old",
        "exec-a",
        started=(NOW - timedelta(minutes=20)).isoformat(),
        heartbeat=(NOW - timedelta(minutes=15)).isoformat(),
    )
    cb = FakeLockCashbook([old])
    lock = _lock(cb, execution="exec-a")

    lock.acquire()

    assert cb.appends == 1
    assert len(cb.rows) == 3
    assert cb.rows[1][5] == "error"
    assert cb.rows[1][6] == "superseded"
    assert cb.rows[2][5] == "running"
    assert cb.rows[2][0] != "claim-old"
    lock.ensure_valid()


def test_rl29_a_failed_first_heartbeat_on_the_reused_row_stops():
    """引き継いだ行への最初の合図が書けなければ、続けない。"""
    existing = _row(
        "claim-before-retry",
        "exec-a",
        started=(NOW - timedelta(minutes=3)).isoformat(),
        heartbeat=(NOW - timedelta(minutes=1)).isoformat(),
    )
    cb = FakeLockCashbook([existing])
    cb.fail_update = RuntimeError("書けない")
    lock = _lock(cb, execution="exec-a")

    with pytest.raises(RunLockLostError):
        lock.acquire()

    assert cb.appends == 0


def test_rl30_an_upper_claim_appearing_later_stops_the_heartbeat():
    """合図のたびに上を見る。あとから上に入られたら書かずに止まる（4.6 の 4）。"""
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, execution="exec-a", clock=clock)
    lock.acquire()
    before = len(cb.updates)
    cb.rows.insert(1, list(_row("claim-rival", "exec-rival")))

    clock.advance(61)
    with pytest.raises(RunLockLostError):
        lock.heartbeat()

    assert len(cb.updates) == before


# ── rl31〜rl40: 再監査の直し（仕様 4.7） ─────────────────────
def test_rl31_a_clock_crossing_ten_minutes_inside_a_row_write_leaves_no_reserved_row(
    monkeypatch,
):
    """時計が `write_cashbook_row` の中で 10 分をまたいでも、予約は `reserved` のまま残らない。

    直列の道。合図が書ける限り止まらない（仕様 4.7 の 1・3）。
    """
    clock = Clock()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(monkeypatch, _config(), scenario, fake, clock)
    original = cb.write_cashbook_row

    def write_across_ten_minutes(*args, **kwargs):
        # 合図の直前に、前の合図から 10 分の境目をまたぐ。書きの後にも進める。
        clock.advance(590)
        value = original(*args, **kwargs)
        clock.advance(20)
        return value

    monkeypatch.setattr(cb, "write_cashbook_row", write_across_ten_minutes)

    result = manager._process_customer(_customer())

    assert result.success == 1
    statuses = [row[5] for row in fake.tabs["処理管理"][1:] if len(row) > 5]
    assert statuses
    assert "reserved" not in statuses
    assert fake.tabs["実行状況"][1][5] == "done"


def _advance_before(cb, monkeypatch, clock, name: str, seconds: float) -> None:
    """呼ぶたびに時計を進める（合図が書ける元気な実行を作る）。"""
    original = getattr(cb, name)

    def wrapper(*args, **kwargs):
        clock.advance(seconds)
        return original(*args, **kwargs)

    monkeypatch.setattr(cb, name, wrapper)


def test_rl32_a_healthy_file_longer_than_ten_minutes_finishes(monkeypatch):
    """1 ファイルの処理が 10 分を超えても、合図が書ける限り最後まで書く（仕様 4.7 の 3）。"""
    clock = Clock()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(monkeypatch, _config(), scenario, fake, clock)
    _advance_before(cb, monkeypatch, clock, "copy_formulas_to_row", 350)
    _advance_before(cb, monkeypatch, clock, "write_cashbook_row", 350)
    _advance_before(cb, monkeypatch, clock, "append_ai_log", 350)

    result = manager._process_customer(_customer())

    assert result.success == 1
    assert clock.value - 1000 > 600  # 1 ファイルで 10 分を超えた
    row = fake.tabs["実行状況"][1]
    assert row[5] == "done"
    assert row[6] != "RunLockLostError"


def test_rl33_a_lock_lost_on_the_last_file_is_not_done_and_master_is_not_completed(
    monkeypatch,
):
    """最後のファイルで名乗りが切れたら `done` にせず、マスターにも完了を書かない。"""
    clock = Clock()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(monkeypatch, _config(), scenario, fake, clock)
    master = manager._master
    original = cb.update_reservation_status

    def lose_after_success(rid, new_status):
        value = original(rid, new_status)
        if new_status == "success":
            # 行を書き終えた直後に、名乗りが閉じられた（取られた）状態を作る。
            clock.advance(61)
            fake.tabs["実行状況"][1][5] = "done"
        return value

    monkeypatch.setattr(cb, "update_reservation_status", lose_after_success)

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    row = fake.tabs["実行状況"][1]
    assert row[5] == "error"
    assert row[6] == "RunLockLostError"
    assert [call[2] for call in master.calls] == ["処理中"]


def test_rl34_finish_on_a_lost_lock_writes_error_not_done():
    """名乗りを失った後に `finish("done")` を呼んでも、`error` を書く（仕様 4.7 の 2）。"""
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()
    assert lock.lost is False

    clock.advance(601)
    with pytest.raises(RunLockLostError):
        lock.ensure_valid()
    assert lock.lost is True

    lock.finish("done", "成功1")

    row = cb.rows[1]
    assert row[5] == "error"
    assert row[6] == "RunLockLostError"


def test_rl35_a_failed_heartbeat_after_ten_minutes_loses_the_lock():
    """合図の書き込みが失敗し、その間に 10 分を過ぎたら止まる（仕様 4.6 の 2）。"""
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()

    def slow_failure(*_args, **_kwargs):
        clock.advance(601)
        raise RuntimeError("書けない")

    cb.update_lock_row = slow_failure
    clock.advance(61)

    with pytest.raises(RunLockLostError):
        lock.heartbeat()

    assert lock.lost is True
    assert cb.updates == []


def test_rl36_a_heartbeat_that_succeeds_after_ten_minutes_does_not_revive():
    """遅れて届いた合図は、書けても名乗りを生き返らせない（仕様 4.6 の 2）。"""
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()
    original = cb.update_lock_row

    def slow_success(row_number, **kwargs):
        clock.advance(601)
        return original(row_number, **kwargs)

    cb.update_lock_row = slow_success
    clock.advance(61)

    with pytest.raises(RunLockLostError):
        lock.heartbeat()

    assert lock.lost is True
    assert len(cb.updates) == 1  # 書けたが、合図としては確定しない
    with pytest.raises(RunLockLostError):
        lock.ensure_valid()


def test_rl37_a_supersede_that_cannot_be_written_still_appends_a_new_claim():
    """古い同じ実行の行を閉じられなくても、ふつうの追記の道へ進む（仕様 4.6 の 3）。"""
    old = _row(
        "claim-old",
        "exec-a",
        started=(NOW - timedelta(minutes=20)).isoformat(),
        heartbeat=(NOW - timedelta(minutes=15)).isoformat(),
    )
    cb = FakeLockCashbook([old])
    cb.fail_update = RuntimeError("書けない")
    lock = _lock(cb, execution="exec-a")

    lock.acquire()

    assert cb.appends == 1
    assert len(cb.rows) == 3
    assert cb.rows[1][5] == "running"  # 閉じられなかった
    assert cb.rows[2][5] == "running"  # 新しい名乗り
    assert lock.lost is False


def test_rl38_a_parallel_skip_heartbeats_before_its_entry(monkeypatch):
    """並行: skip の直前にも合図を書く（仕様 4.5 の 5・4.7 の 3）。"""
    clock = Clock()
    files = [_file("f1", "f1.jpg")]
    scenario = Scenario(files, {})
    fake = EventSheets(seeded_lock=[], seeded_log=[_log_row("f1", -1, "success")])
    manager, cb = _run_with_lock(monkeypatch, _config(workers=2, group=1), scenario, fake, clock)
    original = cb.get_processed_keys

    def keys():
        clock.advance(61)
        return original()

    monkeypatch.setattr(cb, "get_processed_keys", keys)

    result = manager._process_customer(_customer())

    assert result.skipped == 1
    # 名乗り（追記）・skip の直前の合図・終わり。合図を外すと 2 つになる。
    assert fake.events == ["lock", "lock", "lock"]


def test_rl39_a_parallel_text_first_heartbeats_before_its_entry(monkeypatch):
    """並行: text_first の直前にも合図を書く（仕様 4.5 の 5・4.7 の 3・4.8 の 4）。

    時計を 61 秒進め、書きの入口の合図とは別に、text_first の直前の合図が
    1 つ増えることを見る。
    """
    clock = Clock()
    files = [_file("f1", "f1.txt", mime_type="text/plain")]
    item = _item("2031-01-02", 1000)
    scripts = {"f1": Script(text_items=[item])}
    scenario = Scenario(files, scripts)
    fake = EventSheets(seeded_lock=[])
    manager, cb = _run_with_lock(
        monkeypatch,
        _config(workers=2, group=1),
        scenario,
        fake,
        clock,
        corrector=_advancing_corrector(clock, 61),
    )
    original = cb.get_processed_keys

    def keys():
        clock.advance(61)
        return original()

    monkeypatch.setattr(cb, "get_processed_keys", keys)

    result = manager._process_customer(_customer())

    assert result.success == 1
    # 名乗り（追記）・text_first の直前の合図・時計を進めた後の書きの入口の合図。
    # text_first の直前の合図を外すと 2 つになる。
    assert fake.events[:3] == ["lock", "lock", "lock"]
    assert fake.events[3] == "cashbook"


def test_rl40_a_lock_lost_while_recording_duplicates_is_raised(monkeypatch):
    """重複の記録を包む広い except は、名乗りを失った例外を飲み込まない。"""
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _manager(_config(), Scenario([], {}), fake)
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)

    def guard() -> None:
        raise RunLockLostError()

    cb.set_write_guard(guard)
    source = type("_Source", (), {"key": "dup-1"})()
    with pytest.raises(RunLockLostError):
        manager._append_duplicate_records(
            _file("f1", "f1.jpg"),
            cb,
            {0: ReceiptDetails()},
            {0: source},
            NOW.isoformat(),
        )
    assert fake.write_requests() == []


def test_rl41_a_lost_lock_does_not_complete_the_no_receipts_early_return(monkeypatch):
    """レシートなしの早い return でも、名乗りを失っていたら完了にしない（仕様 4.7 の 2）。"""
    clock = Clock()
    scenario = Scenario([], {})
    fake = FakeSheets(seeded_lock=[])
    manager, _cb = _run_with_lock(monkeypatch, _config(), scenario, fake, clock)

    def factory(cashbook, execution, request_id):
        lock = RunLock(cashbook, execution, request_id, now=lambda: NOW, monotonic=clock)
        original = lock.acquire

        def acquire() -> None:
            original()
            lock._lost = True

        lock.acquire = acquire
        return lock

    monkeypatch.setattr(manager_module, "RunLock", factory)

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert [call[2] for call in manager._master.calls] == ["処理中"]
    row = fake.tabs["実行状況"][1]
    assert row[5] == "error"
    assert row[6] == "RunLockLostError"


# ── rl42〜rl46: §4.7 の確かめの直し（仕様 4.8） ─────────────────
def test_rl42_a_single_lock_read_failure_after_the_row_write_does_not_lose_the_lock(
    monkeypatch,
):
    """行を書いた後の状態の更新で読みが 1 回失敗しても、成功のまま終わる（仕様 4.8 の 1）。"""
    clock = Clock()
    files, scripts = _one_file()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(monkeypatch, _config(), scenario, fake, clock)

    state = {"fail": False}
    original_read = cb.read_lock_rows

    def read_lock_rows():
        if state["fail"]:
            state["fail"] = False
            raise RuntimeError("読めない")
        return original_read()

    monkeypatch.setattr(cb, "read_lock_rows", read_lock_rows)

    original_write = cb.write_cashbook_row

    def write_cashbook_row(*args, **kwargs):
        value = original_write(*args, **kwargs)
        # 行を書いた後の状態の更新の確かめで、合図の間隔を過ぎて 1 回だけ読めない。
        clock.advance(61)
        state["fail"] = True
        return value

    monkeypatch.setattr(cb, "write_cashbook_row", write_cashbook_row)

    result = manager._process_customer(_customer())

    assert result.success == 1
    statuses = [row[5] for row in fake.tabs["処理管理"][1:] if len(row) > 5]
    assert statuses
    assert "reserved" not in statuses
    assert "error" not in statuses
    assert fake.tabs["実行状況"][1][5] == "done"


def test_rl43_lock_read_failures_past_ten_minutes_lose_the_lock():
    """合図の読みの失敗が 10 分を超えて続いたら `RunLockLostError`（仕様 4.8 の 1）。"""
    clock = Clock()
    cb = FakeLockCashbook()
    lock = _lock(cb, clock=clock)
    lock.acquire()

    def unreadable() -> list[list]:
        raise RuntimeError("読めない")

    cb.read_lock_rows = unreadable

    # 1 回目は見逃す（書かず、合図の時刻も新しくしない）。
    clock.advance(61)
    lock.heartbeat()
    assert lock.lost is False
    assert cb.updates == []

    # 10 分を過ぎたら止まる。
    clock.advance(540)
    with pytest.raises(RunLockLostError):
        lock.heartbeat()
    assert lock.lost is True
    assert cb.updates == []


def _dual_review_files() -> tuple[list, dict]:
    """画像と文字で金額が違う 1 ファイル（`_write_dual_review` の道）。"""
    files = [_file("f1", "f1.jpg")]
    return files, {
        "f1": Script(
            image_items=[_item("2031-01-02", 900)],
            text_items=[_item("2031-01-02", 1500)],
        )
    }


def test_rl44_a_lock_lost_inside_the_last_dual_review_is_error_and_not_completed(
    monkeypatch,
):
    """最後のファイルの `_write_dual_review` の中で切れたら error・マスターは「処理中」だけ。"""
    clock = Clock()
    files, scripts = _dual_review_files()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(monkeypatch, _config(), scenario, fake, clock)
    original = cb.write_manual_entry_row

    def lose_after_row(*args, **kwargs):
        value = original(*args, **kwargs)
        # 行を書いた後に自分の行の F を閉じ、合図の間隔を過ぎた状態にする。
        fake.tabs["実行状況"][1][5] = "done"
        clock.advance(61)
        return value

    monkeypatch.setattr(cb, "write_manual_entry_row", lose_after_row)

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert [call[2] for call in manager._master.calls] == ["処理中"]
    row = fake.tabs["実行状況"][1]
    assert row[5] == "error"
    assert row[6] == "RunLockLostError"


def test_rl45_a_lock_lost_at_the_grouped_ai_log_is_error_and_not_completed(monkeypatch):
    """`_commit_group` の AI ログの追記で切れたら error・マスターは「処理中」だけ。"""
    clock = Clock()
    files = [_file("f1", "f1.jpg"), _file("f2", "f2.jpg")]
    first = _item("2031-01-02", 1200)
    second = _item("2031-01-09", 900)
    scripts = {
        "f1": Script(image_items=[first], text_items=[first]),
        "f2": Script(image_items=[second], text_items=[second]),
    }
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(monkeypatch, _config(workers=2, group=2), scenario, fake, clock)
    original = cb.append_ai_logs

    def lose_before_ai_logs(*args, **kwargs):
        # まとめの AI ログの追記の入口で、自分の行の F を閉じ、61 秒進める。
        fake.tabs["実行状況"][1][5] = "done"
        clock.advance(61)
        return original(*args, **kwargs)

    monkeypatch.setattr(cb, "append_ai_logs", lose_before_ai_logs)

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert [call[2] for call in manager._master.calls] == ["処理中"]
    row = fake.tabs["実行状況"][1]
    assert row[5] == "error"
    assert row[6] == "RunLockLostError"


def test_rl46_a_stale_signal_on_the_last_file_is_not_completed(monkeypatch):
    """最後のファイルの後に何も書かないまま 10 分を過ぎたら、完了を書かない（仕様 4.8 の 3）。

    名乗りは失っていない（読みも書けている）が、最後に確定した合図から 10 分を
    過ぎている。`lost` を見るだけでは見逃す。
    """
    clock = Clock()
    files, scripts = _dual_review_files()
    scenario = Scenario(files, scripts)
    fake = FakeSheets(seeded_lock=[])
    manager, cb = _run_with_lock(monkeypatch, _config(), scenario, fake, clock)
    original = cb.update_reservation_status

    def slow_final_status(rid, new_status):
        value = original(rid, new_status)
        if new_status == "manual_entry":
            # 最後の書きの後に、何も書かないまま 10 分を過ぎる。
            clock.advance(601)
        return value

    monkeypatch.setattr(cb, "update_reservation_status", slow_final_status)

    with pytest.raises(RunLockLostError):
        manager._process_customer(_customer())

    assert [call[2] for call in manager._master.calls] == ["処理中"]
    row = fake.tabs["実行状況"][1]
    assert row[5] == "error"
    assert row[6] == "RunLockLostError"
