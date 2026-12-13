"""U1〜U8: 書き込みをまとめる（仕様 docs/spec_speed_phase2.md §5・§9）。

Sheets はメモリ上の偽物。ネットワークは使わない。値はすべて架空のもの。
"""

import json
import re
from unittest.mock import MagicMock

import pytest
from googleapiclient.errors import HttpError

from src.config import SheetsConfig
from src.models import (
    AiLogRecord,
    CorrectedItem,
    ProcessRecord,
    ProcessStatus,
    ReceiptDetails,
    ReceiptItem,
)
from src.sheets.client import (
    PROCESS_LOG_HEADERS,
    CashbookClient,
    RowRequest,
    RowWrite,
)

_CELL_RE = re.compile(r"^([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$")


def _col_index(letters: str) -> int:
    value = 0
    for char in letters:
        value = value * 26 + (ord(char) - 64)
    return value - 1


def _split_range(range_text: str) -> tuple[str, str]:
    title, _, cells = range_text.partition("!")
    return title.strip("'"), cells


def _http_error(status: int, reason: str = "backendError") -> HttpError:
    resp = MagicMock()
    resp.status = status
    resp.reason = reason
    body = {"error": {"message": reason, "errors": [{"reason": reason}]}}
    return HttpError(resp, json.dumps(body).encode("utf-8"))


class _Request:
    """execute() のたびに、決めた失敗を順に起こす要求。"""

    def __init__(self, action, failures=None):
        self._action = action
        self._failures = list(failures or [])
        self.executes = 0

    def execute(self):
        self.executes += 1
        if self._failures:
            raise self._failures.pop(0)
        return self._action()


def _log_row(
    *,
    cashbook_row=100,
    status: str = ProcessStatus.RESERVED.value,
    reservation_id: str = "other-rid",
    processed_at: str = "2031-01-02T10:00:00+09:00",
) -> list[str]:
    row = [""] * 17
    row[0] = "other-file"
    row[1] = "other.jpg"
    row[2] = 0
    row[4] = processed_at
    row[5] = status
    row[6] = cashbook_row
    row[10] = reservation_id
    return row


class FakeSheets:
    """CashbookClient が使う範囲だけを真似る、メモリ上の表。"""

    def __init__(self, *, log_rows=None, occupied_rows=None, append_failures=None):
        self.tabs: dict[str, list[list]] = {
            "入力用": [[], [], [], []],
            "処理管理": [list(PROCESS_LOG_HEADERS)],
            "AI詳細ログ": [],
        }
        if log_rows is not None:
            self.tabs["処理管理"] = [list(row) for row in log_rows]
        if occupied_rows:
            self.tabs["入力用"][4:4] = [list(row) for row in occupied_rows]
        self.calls: list[tuple[str, dict]] = []
        self.append_requests: list[_Request] = []
        self.append_failures = list(append_failures or [])
        self.update_failures: list = []
        self.append_hook = None
        self.batch_get_calls = 0
        self.batch_get_error: Exception | None = None
        self.batch_get_error_after: int | None = None
        self.gets: list[str] = []
        self.meta_gets = 0
        self.get_error: Exception | None = None

    # ── API の形 ──────────────────────────────
    def spreadsheets(self):
        return self

    def values(self):
        return self

    def get(self, **kwargs):
        if "range" in kwargs:
            if self.get_error is not None:
                raise self.get_error
            rng = kwargs["range"]
            self.gets.append(rng)
            return _Request(lambda: {"values": self._read(rng)})
        self.meta_gets += 1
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
        if self.batch_get_error is not None and (
            self.batch_get_error_after is None or self.batch_get_calls > self.batch_get_error_after
        ):
            raise self.batch_get_error
        ranges = list(kwargs["ranges"])
        return _Request(lambda: {"valueRanges": [{"values": self._read(r)} for r in ranges]})

    def append(self, **kwargs):
        self.calls.append(("append", kwargs))
        failures = self.append_failures.pop(0) if self.append_failures else []
        request = _Request(lambda: self._apply_append(kwargs), failures)
        self.append_requests.append(request)
        return request

    def update(self, **kwargs):
        self.calls.append(("update", kwargs))
        failures = self.update_failures.pop(0) if self.update_failures else []
        return _Request(lambda: self._apply_update(kwargs), failures)

    def batchUpdate(self, **kwargs):  # noqa: N802 - Google Sheets API の名前
        body = kwargs["body"]
        if "data" in body:
            self.calls.append(("values.batchUpdate", kwargs))
            return _Request(lambda: self._apply_values_batch_update(kwargs))
        self.calls.append(("batchUpdate", kwargs))
        return _Request(lambda: {})

    # ── 表の読み書き ──────────────────────────
    def _apply_append(self, kwargs):
        title, _ = _split_range(kwargs["range"])
        self.tabs.setdefault(title, []).extend([list(row) for row in kwargs["body"]["values"]])
        if self.append_hook is not None:
            appends = sum(1 for call in self.calls if call[0] == "append")
            self.append_hook(appends)
        return {}

    def _apply_update(self, kwargs):
        title, cells = _split_range(kwargs["range"])
        self._write(title, cells, kwargs["body"]["values"])
        return {}

    def _apply_values_batch_update(self, kwargs):
        for item in kwargs["body"]["data"]:
            title, cells = _split_range(item["range"])
            self._write(title, cells, item["values"])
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
                tab.append([])
            target = tab[row_index]
            while len(target) < start_col + len(row):
                target.append("")
            for index, value in enumerate(row):
                target[start_col + index] = value

    # ── テスト用の細工 ────────────────────────
    def insert_log(self, index: int, row: list) -> None:
        self.tabs["処理管理"].insert(index, list(row))


def _client(fake: FakeSheets, config: SheetsConfig | None = None) -> CashbookClient:
    cb = CashbookClient.__new__(CashbookClient)
    cb._config = config or SheetsConfig()
    cb._spreadsheet_id = "dummy"
    cb._sheet_id_cache = {}
    cb._account_code_cache = {}
    cb._reservation_rows = {}
    cb._sleep = MagicMock()
    cb._sheets = fake
    return cb


def _writes(fake: FakeSheets, name: str) -> list[dict]:
    return [kwargs for call_name, kwargs in fake.calls if call_name == name]


def _duplicate(file_id: str = "f9", receipt_index: int = 0) -> ProcessRecord:
    return ProcessRecord(
        file_id=file_id,
        file_name="dup.jpg",
        receipt_index=receipt_index,
        status=ProcessStatus.DUPLICATE.value,
        details=ReceiptDetails(date="2031-01-02", amount=300, vendor="見本商店"),
        duplicate_of="f1",
    )


def _request(file_id: str = "f1", receipt_index: int = 0) -> RowRequest:
    return RowRequest(
        file_id=file_id,
        file_name=f"{file_id}.jpg",
        receipt_index=receipt_index,
        details=ReceiptDetails(date="2031-01-02", amount=1200, vendor="見本商店"),
    )


def _item(**overrides) -> CorrectedItem:
    values = {
        "original": ReceiptItem(),
        "date": "2031-01-02",
        "amount": 1200,
        "vendor": "見本商店",
        "description": "見本の摘要",
        "account": "消耗品費",
        "tax_category": "課税仕入10%",
        "is_expense": True,
    }
    values.update(overrides)
    return CorrectedItem(**values)


class TestU1ExistingRequests:
    """§5.1 の切り出しの後も、1 件ずつの書きは今と同じ形で送る。"""

    def test_append_process_record_without_details_uses_a_to_k_with_eleven_values(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.append_process_record(ProcessRecord(file_id="f1", file_name="a.jpg", receipt_index=0))

        appends = _writes(fake, "append")
        assert len(appends) == 1
        assert appends[0]["range"] == "'処理管理'!A:K"
        assert appends[0]["body"]["values"] == [
            ["f1", "a.jpg", 0, "", "", "", 0, "", "False", "", ""]
        ]

    def test_append_process_record_with_details_uses_a_to_q_with_seventeen_values(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.append_process_record(
            ProcessRecord(
                file_id="f1",
                file_name="a.jpg",
                receipt_index=0,
                status=ProcessStatus.RESERVED.value,
                cashbook_row=5,
                reservation_id="rid-1",
                details=ReceiptDetails(date="2031-01-02", amount=1200, vendor="見本商店"),
            )
        )

        appends = _writes(fake, "append")
        assert len(appends) == 1
        assert appends[0]["range"] == "'処理管理'!A:Q"
        row = appends[0]["body"]["values"][0]
        assert len(row) == 17
        assert row[11:] == ["'2031-01-02", "", "'1200", "'見本商店", "", ""]

    def test_append_ai_log_is_one_request_with_seventeen_values(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.append_ai_log(AiLogRecord(timestamp="2031-01-02T10:00:00+09:00", file_id="f1"))

        appends = _writes(fake, "append")
        assert len(appends) == 1
        assert appends[0]["range"] == "'AI詳細ログ'!A:Q"
        assert len(appends[0]["body"]["values"][0]) == 17

    def test_write_cashbook_row_returns_the_row(self):
        fake = FakeSheets()
        cb = _client(fake)

        assert cb.write_cashbook_row(5, _item(), "link") == 5
        assert len(_writes(fake, "values.batchUpdate")) == 1

    def test_write_manual_entry_row_returns_the_row(self):
        fake = FakeSheets()
        cb = _client(fake)

        assert cb.write_manual_entry_row(6, "link", "2031-01-02", "要確認") == 6
        assert len(_writes(fake, "values.batchUpdate")) == 1


class TestU2AppendProcessRecords:
    def test_three_records_are_one_append_in_the_given_order(self):
        fake = FakeSheets()
        cb = _client(fake)
        records = [
            ProcessRecord(file_id="f1", file_name="a.jpg", receipt_index=0),
            ProcessRecord(
                file_id="f1",
                file_name="a.jpg",
                receipt_index=1,
                details=ReceiptDetails(date="2031-01-02", amount=1200, vendor="見本商店"),
            ),
            ProcessRecord(file_id="f2", file_name="b.jpg", receipt_index=0, duplicate_of="f1"),
        ]

        cb.append_process_records(records)

        appends = _writes(fake, "append")
        assert len(appends) == 1
        assert appends[0]["range"] == "'処理管理'!A:Q"
        values = appends[0]["body"]["values"]
        assert [row[0] for row in values] == ["f1", "f1", "f2"]
        assert [row[2] for row in values] == [0, 1, 0]
        assert [len(row) for row in values] == [17, 17, 17]
        assert values[0][11:] == [""] * 6
        assert values[1][11:] == ["'2031-01-02", "", "'1200", "'見本商店", "", ""]
        assert values[2][16] == "'f1"

    def test_empty_list_sends_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.append_process_records([])

        assert fake.calls == []

    def test_503_is_not_resent_and_executes_once(self):
        fake = FakeSheets(append_failures=[[_http_error(503)]])
        cb = _client(fake)

        with pytest.raises(HttpError):
            cb.append_process_records([_request_record()])

        assert len(fake.append_requests) == 1
        assert fake.append_requests[0].executes == 1
        cb._sleep.assert_not_called()

    def test_429_waits_and_resends_on_the_same_request(self):
        fake = FakeSheets(append_failures=[[_http_error(429)]])
        cb = _client(fake)

        cb.append_process_records([_request_record()])

        assert len(fake.append_requests) == 1
        assert fake.append_requests[0].executes == 2
        assert cb._sleep.call_count == 1
        assert 2.0 <= cb._sleep.call_args.args[0] < 3.0


def _request_record(**overrides) -> ProcessRecord:
    values = {
        "file_id": "f1",
        "file_name": "a.jpg",
        "receipt_index": 0,
        "status": ProcessStatus.RESERVED.value,
        "cashbook_row": 5,
        "reservation_id": "rid-1",
        "details": ReceiptDetails(date="2031-01-02", amount=1200, vendor="見本商店"),
    }
    values.update(overrides)
    return ProcessRecord(**values)


class TestU3ReserveRowsGroup:
    def _entries(self) -> list:
        first = _request("f1", 0)
        second = _request("f1", 1)
        third = RowRequest(file_id="f2", file_name="f2.jpg", receipt_index=0)
        return [_duplicate("f9", 0), first, second, _duplicate("f9", 1), third]

    def test_one_append_in_entry_order_and_rows_in_request_order(self):
        fake = FakeSheets()
        cb = _client(fake)
        entries = self._entries()

        reservations = cb.reserve_rows_group(entries)

        appends = _writes(fake, "append")
        assert len(appends) == 1
        values = appends[0]["body"]["values"]
        assert [row[0] for row in values] == ["f9", "f1", "f1", "f9", "f2"]
        assert [row[2] for row in values] == [0, 0, 1, 1, 0]
        assert [row[5] for row in values] == [
            ProcessStatus.DUPLICATE.value,
            ProcessStatus.RESERVED.value,
            ProcessStatus.RESERVED.value,
            ProcessStatus.DUPLICATE.value,
            ProcessStatus.RESERVED.value,
        ]
        assert [row[6] for row in values] == [0, 5, 6, 0, 7]
        assert [len(row) for row in values] == [17] * 5
        assert values[4][11:] == [""] * 6

        assert [row for row, _ in reservations] == [5, 6, 7]
        assert [rid for _, rid in reservations] == [values[1][10], values[2][10], values[4][10]]

        # 空き行の読みと確かめの読みで 2 回。
        assert fake.batch_get_calls == 2
        first_rid, second_rid, third_rid = (rid for _, rid in reservations)
        assert cb._reservation_rows == {first_rid: 3, second_rid: 4, third_rid: 6}

    def test_no_other_writes_happen(self):
        fake = FakeSheets()
        cb = _client(fake)
        entries = self._entries()

        cb.reserve_rows_group(entries)

        assert [name for name, _ in fake.calls] == ["append"]


class TestU4ReserveRowsGroupConflicts:
    def test_a_conflict_expires_the_own_reservation_and_retries_without_duplicates(self):
        fake = FakeSheets()

        def hook(write_count: int) -> None:
            if write_count == 1:
                # 追記の直後に、別の実行が同じ行を予約した
                fake.insert_log(2, _log_row(cashbook_row=5, reservation_id="other-run"))

        fake.append_hook = hook
        cb = _client(fake)

        reservations = cb.reserve_rows_group([_duplicate(), _request("f1", 0)])

        appends = _writes(fake, "append")
        assert len(appends) == 2
        assert len(appends[0]["body"]["values"]) == 2
        retry_values = appends[1]["body"]["values"]
        assert len(retry_values) == 1
        assert retry_values[0][0] == "f1"
        assert retry_values[0][5] == ProcessStatus.RESERVED.value

        expired = _writes(fake, "values.batchUpdate")
        assert len(expired) == 1
        assert expired[0]["body"] == {
            "valueInputOption": "RAW",
            "data": [{"range": "'処理管理'!F4", "values": [[ProcessStatus.EXPIRED.value]]}],
        }
        assert _writes(fake, "update") == []

        assert [row for row, _ in reservations] == [6]
        assert cb._reservation_rows == {reservations[0][1]: 5}

    def test_three_conflicts_end_with_one_unverified_reservation(self):
        fake = FakeSheets()

        def hook(write_count: int) -> None:
            if write_count <= 3:
                appended = _last_appended_row(fake, write_count - 1)
                fake.insert_log(
                    1,
                    _log_row(cashbook_row=appended[6], reservation_id=f"other-{write_count}"),
                )

        fake.append_hook = hook
        cb = _client(fake)

        reservations = cb.reserve_rows_group([_duplicate(), _request("f1", 0)])

        appends = _writes(fake, "append")
        assert len(appends) == 4
        assert [len(append["body"]["values"]) for append in appends] == [2, 1, 1, 1]
        assert [append["body"]["values"][0][5] for append in appends[1:]] == [
            ProcessStatus.RESERVED.value
        ] * 3

        expired = _writes(fake, "values.batchUpdate")
        assert len(expired) == 3
        assert [len(item["body"]["data"]) for item in expired] == [1, 1, 1]

        assert [row for row, _ in reservations] == [8]
        assert cb._reservation_rows == {}


def _last_appended_row(fake: FakeSheets, index: int) -> list:
    appends = _writes(fake, "append")
    return appends[index]["body"]["values"][-1]


class TestU4ConflictCleanup:
    def test_a_missing_and_a_twice_found_id_go_to_the_one_by_one_path(self, caplog, monkeypatch):
        from src.sheets import client as client_module

        monkeypatch.setattr(client_module.logger, "propagate", True)
        caplog.set_level("ERROR", logger="receipt_ocr")
        fake = FakeSheets()
        current: dict[str, tuple[str, str]] = {"rids": ("", "")}

        def hook(write_count: int) -> None:
            if write_count == 1:
                values = _writes(fake, "append")[0]["body"]["values"]
                rid0, rid1 = values[0][10], values[1][10]
                current["rids"] = (rid0, rid1)
                log = fake.tabs["処理管理"]
                # 自分の 1 つ目の予約の行を消す（確かめで 0 回）。
                log[:] = [row for row in log if not (len(row) > 10 and row[10] == rid0)]
                # 2 つ目の予約の行を増やす（確かめで 2 回）。
                row1 = next(row for row in log if len(row) > 10 and row[10] == rid1)
                log.append(list(row1))
                # 別の実行が同じ行を予約した（ぶつかりを作る）。
                fake.insert_log(1, _log_row(cashbook_row=5, reservation_id="other-run"))
            elif write_count == 2:
                # やり直しの確かめが、前の回の残りでまたぶつからないように片付ける。
                rid0, rid1 = current["rids"]
                log = fake.tabs["処理管理"]
                log[:] = [
                    row
                    for row in log
                    if not (len(row) > 10 and row[10] in (rid0, rid1, "other-run"))
                ]

        fake.append_hook = hook
        cb = _client(fake)
        calls: list[tuple[str, str]] = []
        original = cb.update_reservation_status

        def spy(reservation_id: str, new_status: str) -> bool:
            calls.append((reservation_id, new_status))
            return original(reservation_id, new_status)

        cb.update_reservation_status = spy

        reservations = cb.reserve_rows_group([_request("f1", 0), _request("f1", 1)])

        rid0, rid1 = current["rids"]
        # 0 回の ID も 2 回の ID も、1 件ずつの「読み直して探す」へ回る。
        assert calls == [
            (rid0, ProcessStatus.EXPIRED.value),
            (rid1, ProcessStatus.EXPIRED.value),
        ]
        assert _writes(fake, "values.batchUpdate") == []
        # 無い ID は 1 回読み直す（2 回）＋ 2 回の ID は 1 回で計 3 回。
        assert fake.gets.count("'処理管理'!A:Q") == 3
        assert len(reservations) == 2
        missing_logs = [
            record
            for record in caplog.records
            if getattr(record, "step", None) == "reservation_status_missing"
        ]
        assert len(missing_logs) == 1


class TestU5ReserveRowsGroupReads:
    def test_only_duplicate_records_appends_once_and_returns_empty(self):
        fake = FakeSheets()
        cb = _client(fake)

        assert cb.reserve_rows_group([_duplicate("f9", 0), _duplicate("f9", 1)]) == []

        appends = _writes(fake, "append")
        assert len(appends) == 1
        assert len(appends[0]["body"]["values"]) == 2
        assert fake.batch_get_calls == 0

    def test_empty_entries_send_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)

        assert cb.reserve_rows_group([]) == []
        assert fake.calls == []

    def test_a_failed_verification_read_is_raised(self):
        fake = FakeSheets()
        fake.batch_get_error = _http_error(403, "forbidden")
        fake.batch_get_error_after = 1
        cb = _client(fake)

        with pytest.raises(HttpError):
            cb.reserve_rows_group([_request("f1", 0)])

        assert fake.batch_get_calls == 2
        assert len(_writes(fake, "append")) == 1
        assert cb._reservation_rows == {}


class TestU6CopyFormulasToRows:
    def test_rows_are_copied_in_ascending_order_in_one_request(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.copy_formulas_to_rows([9, 7, 8])

        calls = _writes(fake, "batchUpdate")
        assert len(calls) == 1
        requests = calls[0]["body"]["requests"]
        assert len(requests) == 6
        assert [r["copyPaste"]["destination"]["startRowIndex"] for r in requests] == [
            6,
            6,
            7,
            7,
            8,
            8,
        ]

        expected: list[dict] = []
        for row in (7, 8, 9):
            one = FakeSheets()
            _client(one).copy_formulas_to_row(row)
            expected.extend(_writes(one, "batchUpdate")[0]["body"]["requests"])
        assert requests == expected

    def test_the_start_row_itself_is_skipped(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.copy_formulas_to_rows([5, 6])

        requests = _writes(fake, "batchUpdate")[0]["body"]["requests"]
        assert [r["copyPaste"]["destination"]["startRowIndex"] for r in requests] == [5, 5]

    def test_empty_rows_sends_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.copy_formulas_to_rows([])

        assert fake.calls == []

    def test_no_formula_columns_sends_nothing(self):
        fake = FakeSheets()
        cb = _client(fake, SheetsConfig(formula_copy_columns=()))

        cb.copy_formulas_to_rows([7])

        assert fake.calls == []


class TestU7WriteRowsAndMarkWritten:
    def _writes_list(self) -> list[tuple[int, str, RowWrite]]:
        return [
            (5, "rid-known", RowWrite(kind="item", file_link="link", item=_item())),
            (
                6,
                "rid-unknown",
                RowWrite(
                    kind="item",
                    file_link="link",
                    item=_item(description="別の摘要"),
                    error_detail="同じファイルの重複",
                ),
            ),
            (
                7,
                "rid-manual",
                RowWrite(
                    kind="manual",
                    file_link="link",
                    date_hint="2031-01-03",
                    error_hint="両読み要確認",
                    corrected=_item(description=None),
                    short_label="※金額要確認",
                    amount=900,
                ),
            ),
        ]

    def _expected_row_data(self) -> list[dict]:
        other = FakeSheets()
        cb = _client(other)
        cb.write_cashbook_row(5, _item(), "link")
        cb.write_cashbook_row(
            6, _item(description="別の摘要"), "link", error_detail="同じファイルの重複"
        )
        cb.write_manual_entry_row(
            7,
            "link",
            "2031-01-03",
            "両読み要確認",
            corrected=_item(description=None),
            short_label="※金額要確認",
            amount=900,
        )
        data: list[dict] = []
        for body in _writes(other, "values.batchUpdate"):
            data.extend(body["body"]["data"])
        return data

    def _fake(self) -> FakeSheets:
        # 覚えている予約 ID は、それぞれ自分の処理管理の行（F 列）にだけ結び付く。
        # 行 2: rid-unknown（これは覚えない）/ 行 3: rid-known / 行 4: rid-manual。
        return FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(cashbook_row=10, reservation_id="rid-unknown"),
                _log_row(cashbook_row=5, reservation_id="rid-known"),
                _log_row(cashbook_row=7, reservation_id="rid-manual"),
            ]
        )

    def _remembered(self) -> dict[str, int]:
        return {"rid-known": 3, "rid-manual": 4}

    def test_row_values_and_written_go_in_one_request(self):
        fake = self._fake()
        cb = _client(fake)
        cb._reservation_rows = self._remembered()
        expected = self._expected_row_data()

        cb.write_rows_and_mark_written(self._writes_list())

        calls = _writes(fake, "values.batchUpdate")
        assert len(calls) == 1
        body = calls[0]["body"]
        assert body["valueInputOption"] == "USER_ENTERED"
        data = body["data"]
        # 先頭は全部の予約 ID の `written`（`writes` の順。調べた行も同じ要求）。
        assert data[:3] == [
            {"range": "'処理管理'!F3", "values": [[ProcessStatus.WRITTEN.value]]},
            {"range": "'処理管理'!F2", "values": [[ProcessStatus.WRITTEN.value]]},
            {"range": "'処理管理'!F4", "values": [[ProcessStatus.WRITTEN.value]]},
        ]
        assert data[3:] == expected
        assert all("!D" not in item["range"] and "!N" not in item["range"] for item in data)

    def test_an_unknown_id_is_looked_up_and_written_in_the_same_batch(self):
        fake = self._fake()
        cb = _client(fake)
        cb._reservation_rows = self._remembered()
        expected = self._expected_row_data()

        cb.write_rows_and_mark_written(self._writes_list())

        assert _writes(fake, "update") == []
        assert fake.gets == ["'処理管理'!A:Q"]
        calls = _writes(fake, "values.batchUpdate")
        assert len(calls) == 1
        data = calls[0]["body"]["data"]
        # 先頭は全部の予約 ID の `written`（`writes` の順。調べた行も同じ要求）。
        assert data[:3] == [
            {"range": "'処理管理'!F3", "values": [[ProcessStatus.WRITTEN.value]]},
            {"range": "'処理管理'!F2", "values": [[ProcessStatus.WRITTEN.value]]},
            {"range": "'処理管理'!F4", "values": [[ProcessStatus.WRITTEN.value]]},
        ]
        assert data[3:] == expected

    def test_an_unknown_id_read_failure_stops_before_the_value_batch(self):
        fake = self._fake()
        fake.get_error = _http_error(403, "forbidden")
        cb = _client(fake)
        cb._reservation_rows = self._remembered()

        with pytest.raises(HttpError):
            cb.write_rows_and_mark_written(self._writes_list())

        assert fake.gets == []
        assert fake.calls == []

    def test_an_unknown_kind_is_a_value_error_before_any_request(self):
        fake = FakeSheets()
        cb = _client(fake)

        with pytest.raises(ValueError):
            cb.write_rows_and_mark_written(
                [
                    (5, "rid", RowWrite(kind="other", file_link="link", item=_item())),
                ]
            )

        assert fake.calls == []

    def test_empty_writes_send_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.write_rows_and_mark_written([])

        assert fake.calls == []

    def test_an_unknown_kind_after_a_valid_write_still_sends_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)
        cb._account_code_cache = None

        with pytest.raises(ValueError):
            cb.write_rows_and_mark_written(
                [
                    (5, "rid-known", RowWrite(kind="item", file_link="link", item=_item())),
                    (6, "rid-2", RowWrite(kind="other", file_link="link")),
                ]
            )

        assert fake.calls == []
        assert fake.gets == []


class TestU8AppendAiLogsAndStatuses:
    def test_ai_logs_are_one_append_in_order(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.append_ai_logs(
            [
                AiLogRecord(timestamp="2031-01-02T10:00:00+09:00", file_id="f1", memo="a"),
                AiLogRecord(timestamp="2031-01-02T10:00:01+09:00", file_id="f2", memo="b"),
            ]
        )

        appends = _writes(fake, "append")
        assert len(appends) == 1
        assert appends[0]["range"] == "'AI詳細ログ'!A:Q"
        values = appends[0]["body"]["values"]
        assert [len(row) for row in values] == [17, 17]
        assert [row[0] for row in values] == [
            "2031-01-02T10:00:00+09:00",
            "2031-01-02T10:00:01+09:00",
        ]

    def test_empty_ai_logs_send_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.append_ai_logs([])

        assert fake.calls == []

    def test_remembered_statuses_are_one_request(self):
        fake = FakeSheets()
        cb = _client(fake)
        cb._reservation_rows = {"r1": 3, "r2": 5}

        cb.update_reservation_statuses(
            [
                ("r1", ProcessStatus.SUCCESS.value),
                ("r2", ProcessStatus.LOW_CONFIDENCE.value),
            ]
        )

        calls = _writes(fake, "values.batchUpdate")
        assert len(calls) == 1
        assert calls[0]["body"] == {
            "valueInputOption": "RAW",
            "data": [
                {"range": "'処理管理'!F3", "values": [[ProcessStatus.SUCCESS.value]]},
                {"range": "'処理管理'!F5", "values": [[ProcessStatus.LOW_CONFIDENCE.value]]},
            ],
        }
        assert fake.gets == []

    def test_unknown_statuses_are_read_and_written_one_by_one(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(cashbook_row=10, reservation_id="known-in-sheet"),
            ]
        )
        cb = _client(fake)
        cb._reservation_rows = {"r1": 3}

        cb.update_reservation_statuses(
            [
                ("r1", ProcessStatus.SUCCESS.value),
                ("known-in-sheet", ProcessStatus.MANUAL_ENTRY.value),
            ]
        )

        calls = _writes(fake, "values.batchUpdate")
        assert len(calls) == 1
        assert calls[0]["body"]["data"] == [
            {"range": "'処理管理'!F3", "values": [[ProcessStatus.SUCCESS.value]]}
        ]
        updates = _writes(fake, "update")
        assert len(updates) == 1
        assert updates[0]["range"] == "'処理管理'!F2"
        assert updates[0]["body"]["values"] == [[ProcessStatus.MANUAL_ENTRY.value]]

    def test_empty_statuses_send_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)

        cb.update_reservation_statuses([])

        assert fake.calls == []
