"""実行の止め（仕様 4.3・4.4・4.5）のテスト rl01〜rl20。

Sheets・Drive・OCR・AI はすべて偽物。値は架空のものだけを使う。
時計は差し替え、実際には待たない。
"""

import logging
from datetime import datetime, timedelta, timezone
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
from src.models import AiLogRecord, CorrectedItem, CustomerRow, ProcessRecord
from src.processing.manager import ProcessingManager
from src.sheets.client import CashbookClient, RowRequest, RowWrite
from src.sheets.run_lock import (
    RUN_LOCK_HEADERS,
    CashbookBusyError,
    RunLock,
    RunLockHeaderError,
    RunLockLostError,
)
from tests.test_manager_group import LOCK_TITLE, FakeSheets, _client, _split_range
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
def test_rl21_every_write_entry_checks_the_guard_first():
    """書く入口はすべて、最初に確かめを呼ぶ（仕様 4.6 の 1）。"""
    fake = FakeSheets(seeded_lock=[])
    cb = _client(fake)
    called: list[str] = []

    def guard() -> None:
        called.append("checked")
        raise RunLockLostError()

    cb.set_write_guard(guard)
    item = CorrectedItem(
        original=_item("2031-01-02", 1200),
        date="2031-01-02",
        amount=1200,
        vendor="見本商店",
        description="見本の摘要",
    )
    record = ProcessRecord(file_id="f1", file_name="f1.jpg", receipt_index=0)
    ai_log = AiLogRecord()
    writers = [
        lambda: cb.reserve_rows(1, "f1", "f1.jpg", [0]),
        lambda: cb.reserve_rows_group(
            [RowRequest(file_id="f1", file_name="f1.jpg", receipt_index=0)]
        ),
        lambda: cb.update_reservation_status("rid-1", "success"),
        lambda: cb.update_reservation_statuses([("rid-1", "success")]),
        lambda: cb.cleanup_stale_reservations(),
        lambda: cb.recover_stale_written(),
        lambda: cb.copy_formulas_to_row(5),
        lambda: cb.copy_formulas_to_rows([5]),
        lambda: cb.write_cashbook_row(5, item, "https://drive.google.com/file/d/f1/view"),
        lambda: cb.write_manual_entry_row(5, "link", "2031-01-02", "見本"),
        lambda: cb.write_rows_and_mark_written(
            [
                (
                    5,
                    "rid-1",
                    RowWrite(
                        kind="manual",
                        file_link="link",
                        date_hint="2031-01-02",
                        error_hint="見本",
                    ),
                )
            ]
        ),
        lambda: cb.append_process_record(record),
        lambda: cb.append_process_records([record]),
        lambda: cb.append_ai_log(ai_log),
        lambda: cb.append_ai_logs([ai_log]),
    ]

    for write in writers:
        before = len(fake.requests)
        with pytest.raises(RunLockLostError):
            write()
        # 確かめで止まるので、Sheets の API は 1 つも呼ばない。
        assert len(fake.requests) == before
    assert len(called) == len(writers)

    # 名乗りタブの読み書きと、見出しの用意は確かめの対象外（仕様 4.6 の 1）。
    cb.read_lock_rows()
    cb.append_lock_row(["claim-x", "exec-x", "", "", "", "running", "", ""])
    cb.update_lock_row(2, heartbeat_at="2031-01-02T10:00:00+09:00")
    cb.ensure_log_sheets_exist()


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
    """読み（ダウンロード）でも時計を 61 秒進める。合図が毎回書かれるようにする。"""
    files, scripts = _two_files()
    for script in scripts.values():
        script.download_hook = lambda: clock.advance(61)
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
        "lock",  # 1 本目の合図
        "cashbook",
        "lock",  # 2 本目の合図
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
