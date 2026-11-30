"""`TARGET_SCOPE=direct` の入口（仕様 4.1・4.2・4.4）のテスト di01〜di13。

API は偽物。ID・名前は架空のものだけを使う。
"""

import os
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
    _build_runtime_config,
)
from src.models import CustomerRow
from src.processing.manager import ProcessingManager
from src.sheets.direct import DirectMasterClient
from src.sheets.run_lock import RunLock
from tests.test_manager_group import FakeSheets, _client
from tests.test_manager_parallel import (
    Scenario,
    ScenarioAi,
    ScenarioDrive,
    ScenarioOcr,
    ScenarioSecond,
    Script,
    _corrector,
    _file,
    _item,
    _make_factory,
)

FOLDER = "folder-abcdefghij"
CASHBOOK = "cashbook-0123456789"
REQUEST = "0123abcd-1234-4abc-9def-0123456789ab"
LABEL = "customer-01"

_NEW_ENV = (
    "TARGET_FOLDER_ID",
    "TARGET_CASHBOOK_ID",
    "TARGET_LABEL",
    "RUN_REQUEST_ID",
    "CLOUD_RUN_EXECUTION",
)


def _clear(monkeypatch) -> None:
    for name in (
        "RUN_MODE",
        "TARGET_SCOPE",
        "TARGET_ROW",
        "MASTER_SPREADSHEET_ID",
        *_NEW_ENV,
    ):
        monkeypatch.delenv(name, raising=False)


def _direct(monkeypatch, **overrides) -> None:
    _clear(monkeypatch)
    values = {
        "TARGET_SCOPE": "direct",
        "TARGET_FOLDER_ID": FOLDER,
        "TARGET_CASHBOOK_ID": CASHBOOK,
        "TARGET_LABEL": LABEL,
        "RUN_REQUEST_ID": REQUEST,
    }
    values.update(overrides)
    for name, value in values.items():
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)


# ── di01〜di08: 設定 ─────────────────────────────────────
def test_di01_direct_requires_the_folder_id(monkeypatch):
    _direct(monkeypatch, TARGET_FOLDER_ID=None)
    with pytest.raises(ValueError, match="TARGET_FOLDER_ID"):
        _build_runtime_config()

    # C4: 起動時に終了コード 1。API の実体を 1 つも作らない。
    master_cls, direct_cls, managers, _logger = _patch_main(monkeypatch)
    assert main_module.main() == 1
    master_cls.assert_not_called()
    direct_cls.assert_not_called()
    managers.assert_not_called()


def test_di02_direct_requires_the_cashbook_id(monkeypatch):
    _direct(monkeypatch, TARGET_CASHBOOK_ID=None)
    with pytest.raises(ValueError, match="TARGET_CASHBOOK_ID"):
        _build_runtime_config()


def test_di03_direct_requires_the_run_request_id(monkeypatch):
    _direct(monkeypatch, RUN_REQUEST_ID=None)
    with pytest.raises(ValueError, match="RUN_REQUEST_ID"):
        _build_runtime_config()


def test_di04_a_malformed_folder_id_is_rejected_without_its_value(monkeypatch):
    _direct(monkeypatch, TARGET_FOLDER_ID="short")
    with pytest.raises(ValueError) as error:
        _build_runtime_config()
    assert "TARGET_FOLDER_ID" in str(error.value)
    assert "short" not in str(error.value)

    # C4: 形の違いも、何も読まず・書かずに終了コード 1
    master_cls, direct_cls, managers, _logger = _patch_main(monkeypatch)
    assert main_module.main() == 1
    master_cls.assert_not_called()
    direct_cls.assert_not_called()
    managers.assert_not_called()


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("TARGET_CASHBOOK_ID", "short"),
        ("RUN_REQUEST_ID", "not-a-uuid"),
        ("TARGET_LABEL", "has space"),
    ],
)
def test_di05_malformed_values_are_rejected_without_their_values(monkeypatch, name, value):
    _direct(monkeypatch, **{name: value})
    with pytest.raises(ValueError) as error:
        _build_runtime_config()
    assert name in str(error.value)
    assert value not in str(error.value)


def test_di06_direct_does_not_mix_with_target_row(monkeypatch):
    _direct(monkeypatch, TARGET_ROW="5")
    with pytest.raises(ValueError) as error:
        _build_runtime_config()
    assert "TARGET_ROW" in str(error.value)
    assert "5" not in str(error.value)


def test_di07_ids_without_direct_are_rejected(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("TARGET_SCOPE", "all")
    monkeypatch.setenv("TARGET_FOLDER_ID", FOLDER)
    with pytest.raises(ValueError) as error:
        _build_runtime_config()
    assert "TARGET_FOLDER_ID" in str(error.value)

    monkeypatch.delenv("TARGET_FOLDER_ID")
    monkeypatch.setenv("TARGET_CASHBOOK_ID", CASHBOOK)
    with pytest.raises(ValueError) as error:
        _build_runtime_config()
    assert "TARGET_CASHBOOK_ID" in str(error.value)


def test_di08_compare_ignores_the_direct_values_and_execution_name_is_set(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("RUN_MODE", "compare")
    monkeypatch.setenv("TARGET_SCOPE", "row")
    monkeypatch.setenv("TARGET_FOLDER_ID", "short")
    monkeypatch.setenv("TARGET_CASHBOOK_ID", "short")
    monkeypatch.setenv("RUN_REQUEST_ID", "short")
    monkeypatch.setenv("TARGET_LABEL", "has space")
    monkeypatch.setenv("TARGET_ROW", "abc")
    monkeypatch.setenv("CLOUD_RUN_EXECUTION", "job-exec-1")

    runtime = _build_runtime_config()

    assert runtime.is_compare
    assert not runtime.is_direct
    assert runtime.target_folder_id == ""
    assert runtime.target_cashbook_id == ""
    assert runtime.execution_name == "job-exec-1"

    monkeypatch.delenv("CLOUD_RUN_EXECUTION")
    local = _build_runtime_config()
    assert local.execution_name.startswith("local-")
    suffix = local.execution_name[len("local-") :]
    assert len(suffix) == 36
    assert suffix.count("-") == 4


# ── di09〜di13: 入口 ─────────────────────────────────────
def _patch_main(monkeypatch):
    master_cls = MagicMock()
    direct_cls = MagicMock()
    managers = MagicMock()
    managers.return_value.run.return_value = {}
    logger = MagicMock()
    monkeypatch.setattr(main_module, "DriveClient", MagicMock())
    monkeypatch.setattr(main_module, "create_ocr_engine", MagicMock())
    monkeypatch.setattr(main_module, "create_ai_extractor", MagicMock())
    monkeypatch.setattr(main_module, "MasterSheetClient", master_cls)
    monkeypatch.setattr(main_module, "DirectMasterClient", direct_cls)
    monkeypatch.setattr(main_module, "ProcessingManager", managers)
    monkeypatch.setattr(main_module, "RuleCorrector", MagicMock())
    monkeypatch.setattr(main_module, "setup_logger", MagicMock(return_value=logger))
    monkeypatch.setattr(main_module, "run_compare", MagicMock(return_value=0))
    return master_cls, direct_cls, managers, logger


def test_di09_direct_does_not_construct_the_master_client(monkeypatch):
    _direct(monkeypatch)
    master_cls, direct_cls, managers, _logger = _patch_main(monkeypatch)

    assert main_module.main() == 0

    master_cls.assert_not_called()
    direct_cls.assert_called_once()
    runtime = direct_cls.call_args.args[0]
    assert runtime.is_direct
    assert direct_cls.call_args.args[1] == "当方記帳"
    assert managers.call_args.kwargs["master"] is direct_cls.return_value


def test_di10_direct_runs_without_master_spreadsheet_id(monkeypatch):
    _direct(monkeypatch)
    _master_cls, _direct_cls, _managers, logger = _patch_main(monkeypatch)
    assert "MASTER_SPREADSHEET_ID" not in os.environ

    assert main_module.main() == 0

    assert all(
        "MASTER_SPREADSHEET_ID 未設定" not in str(call) for call in logger.error.call_args_list
    )


def test_di11_direct_touches_exactly_one_folder_and_one_cashbook(monkeypatch):
    """C3: 渡された 1 フォルダ・1 出納帳以外に触れない。"""
    runtime = RuntimeConfig(
        target_scope="direct",
        target_folder_id=FOLDER,
        target_cashbook_id=CASHBOOK,
        target_label=LABEL,
        run_request_id=REQUEST,
        execution_name="exec-1",
    )
    direct = DirectMasterClient(runtime, "当方記帳")
    assert not hasattr(direct, "_service")
    rows = direct.read_customer_rows()
    assert len(rows) == 1
    assert rows[0].row_number == 0
    assert rows[0].customer_name == LABEL
    assert rows[0].folder_id == FOLDER
    assert rows[0].spreadsheet_id == CASHBOOK

    config = AppConfig(
        master=MasterConfig(),
        template=TemplateConfig(),
        drive=DriveConfig(),
        sheets=SheetsConfig(),
        ocr=OcrConfig(),
        ai=AiConfig(),
        dry_run=True,
        runtime=runtime,
    )
    drive = MagicMock()
    drive.list_files.return_value = []
    cashbook_cls = MagicMock()
    monkeypatch.setattr(manager_module, "CashbookClient", cashbook_cls)
    manager = ProcessingManager(
        config=config,
        drive=drive,
        master=direct,
        ocr=MagicMock(),
        ai=MagicMock(),
        corrector=MagicMock(),
    )

    manager.run()

    assert drive.list_files.call_count == 1
    assert drive.list_files.call_args.args[0] == FOLDER
    assert cashbook_cls.call_count == 1
    assert cashbook_cls.call_args.kwargs["spreadsheet_id"] == CASHBOOK


# ── C5: all / selected / validate の呼び出しの列 ─────────────
class _Master:
    def __init__(self, customers: list[CustomerRow]):
        self.customers = list(customers)
        self.calls: list[tuple] = []

    def read_customer_rows(self) -> list[CustomerRow]:
        return list(self.customers)

    def update_customer_status(self, row: int, status: str, now: str) -> None:
        self.calls.append(("update_customer_status", row, status, now))


def _customer_row(row: int) -> CustomerRow:
    return CustomerRow(
        row_number=row,
        customer_name=f"見本顧客{row}",
        entry_type="当方記帳",
        folder_url="https://drive.google.com/drive/folders/sample-folder-1",
        sheet_url="https://docs.google.com/spreadsheets/d/sample-sheet-1/edit",
    )


class _NoLock:
    def __init__(self, *_args, **_kwargs):
        pass

    def acquire(self) -> None:
        pass

    def heartbeat(self) -> None:
        pass

    def finish(self, *_args) -> None:
        pass


def _signature(fake: FakeSheets, drive: ScenarioDrive):
    calls: list[tuple] = []
    for entry in fake.requests:
        kind = entry["kind"]
        if kind == "append":
            calls.append(("append", entry["sheet"]))
        elif kind in ("read", "update"):
            calls.append((kind, entry.get("range")))
        elif kind == "batchGet":
            calls.append(("batchGet", tuple(entry["ranges"])))
        elif kind == "values.batchUpdate":
            calls.append(("batchUpdate", tuple(sorted(item["range"] for item in entry["data"]))))
        else:
            calls.append((kind,))
    writes = [(name, file_id) for name, file_id, _thread, *_rest in drive.writes()]
    return calls, writes


def _run_scope(monkeypatch, scope: str, *, validate: bool, lock_class):
    files = [_file("f1", "r1.jpg")]
    item = _item("2031-01-02", 1200)
    scripts = {"f1": Script(image_items=[item], text_items=[item])}
    scenario = Scenario(files, scripts)
    fake = FakeSheets()
    config = AppConfig(
        master=MasterConfig(spreadsheet_id="sample-master"),
        template=TemplateConfig(),
        drive=DriveConfig(),
        sheets=SheetsConfig(),
        ocr=OcrConfig(),
        ai=AiConfig(flow="dual", second_reader_model="gemini-3.8-flash"),
        dry_run=validate,
        runtime=RuntimeConfig(
            run_mode="validate" if validate else "prod",
            target_scope=scope,
            target_row=3 if scope == "selected" else None,
            execution_name="exec-c5",
        ),
    )
    master = _Master([_customer_row(2), _customer_row(3)])
    drive = ScenarioDrive(scenario, main=True, files=files)
    manager = ProcessingManager(
        config=config,
        drive=drive,
        master=master,
        ocr=ScenarioOcr(scenario, main=True),
        ai=ScenarioAi(scenario, main=True),
        corrector=_corrector(),
        second_ai=ScenarioSecond(scenario, main=True),
        read_resources_factory=_make_factory(scenario),
    )
    cb = _client(fake)
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)
    monkeypatch.setattr(manager_module, "RunLock", lock_class)
    manager.run()
    return fake, drive


@pytest.mark.parametrize(
    ("scope", "validate"), [("all", False), ("selected", False), ("all", True)]
)
def test_di12_calls_are_the_same_except_for_the_lock(monkeypatch, scope, validate):
    """C5: 名乗り以外の Sheets・Drive の呼び出しの列が変わらない。"""
    base = _run_scope(monkeypatch, scope, validate=validate, lock_class=_NoLock)
    real = _run_scope(monkeypatch, scope, validate=validate, lock_class=RunLock)
    assert _signature(real[0], real[1]) == _signature(base[0], base[1])
    if validate:
        assert real[0].lock_requests == []


def test_di13_the_start_log_shows_the_label_and_request_id_but_not_the_ids(monkeypatch):
    _direct(monkeypatch)
    _master_cls, _direct_cls, _managers, logger = _patch_main(monkeypatch)

    assert main_module.main() == 0

    starts = [
        call
        for call in logger.info.call_args_list
        if call.kwargs.get("extra", {}).get("step") == "job_start"
    ]
    assert len(starts) == 1
    message = starts[0].args[0]
    assert "target_scope=direct" in message
    assert f"target_label={LABEL}" in message
    assert f"run_request_id={REQUEST}" in message
    assert FOLDER not in message
    assert CASHBOOK not in message
    assert all(
        FOLDER not in str(call) and CASHBOOK not in str(call) for call in logger.info.call_args_list
    )
