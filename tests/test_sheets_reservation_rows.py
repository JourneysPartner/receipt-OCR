"""T16〜T19: 予約の読みを 1 回にまとめる・状態の書き換えで読み直さない（仕様 §7.2〜§7.4）。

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
    ProcessStatus,
    ReceiptDetails,
    ReceiptItem,
)
from src.sheets.client import (
    _MALFORMED_BATCH_GET,
    PROCESS_LOG_HEADERS,
    ActiveReservation,
    CashbookClient,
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


class _Exec:
    def __init__(self, result=None):
        self._result = result if result is not None else {}

    def execute(self):
        return self._result


def _http_error(status: int, reason: str = "backendError") -> HttpError:
    resp = MagicMock()
    resp.status = status
    resp.reason = reason
    body = {"error": {"message": reason, "errors": [{"reason": reason}]}}
    return HttpError(resp, json.dumps(body).encode("utf-8"))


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

    def __init__(self, *, log_rows=None, occupied_rows=None):
        self.tabs: dict[str, list[list]] = {
            "入力用": [[], [], [], []],
            "処理管理": [list(PROCESS_LOG_HEADERS)],
            "AI詳細ログ": [],
        }
        if log_rows is not None:
            self.tabs["処理管理"] = [list(row) for row in log_rows]
        if occupied_rows:
            self.tabs["入力用"][4:4] = [list(row) for row in occupied_rows]
        self.batch_get_calls = 0
        self.batch_get_ranges: list[list[str]] = []
        self.batch_get_error: Exception | None = None
        self.batch_get_error_after: int | None = None
        self.batch_get_payloads: dict[int, dict] = {}
        self.get_error: Exception | None = None
        self.missing_value_ranges: set[str] = set()
        self.gets: list[str] = []
        self.meta_gets = 0
        self.writes: list[tuple] = []
        self.append_hook = None

    # ── 読み ──────────────────────────────────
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
            if rng in self.missing_value_ranges:
                return _Exec({})
            return _Exec({"values": self._read(rng)})
        self.meta_gets += 1
        return _Exec(
            {
                "sheets": [
                    {"properties": {"title": title, "sheetId": index}}
                    for index, title in enumerate(self.tabs)
                ]
            }
        )

    def batchGet(self, **kwargs):  # noqa: N802 - Google Sheets API の名前
        self.batch_get_calls += 1
        ranges = list(kwargs["ranges"])
        self.batch_get_ranges.append(ranges)
        if self.batch_get_error is not None and (
            self.batch_get_error_after is None or self.batch_get_calls > self.batch_get_error_after
        ):
            raise self.batch_get_error
        if self.batch_get_calls in self.batch_get_payloads:
            return _Exec(self.batch_get_payloads[self.batch_get_calls])
        value_ranges = []
        for rng in ranges:
            if rng in self.missing_value_ranges:
                value_ranges.append({})
            else:
                value_ranges.append({"values": self._read(rng)})
        return _Exec({"valueRanges": value_ranges})

    # ── 書き ──────────────────────────────────
    def append(self, **kwargs):
        title, _ = _split_range(kwargs["range"])
        self.tabs.setdefault(title, []).extend([list(row) for row in kwargs["body"]["values"]])
        self.writes.append(("append", kwargs["range"], kwargs["body"]["values"]))
        if self.append_hook is not None:
            appends = sum(1 for write in self.writes if write[0] == "append")
            self.append_hook(appends)
        return _Exec()

    def update(self, **kwargs):
        title, cells = _split_range(kwargs["range"])
        self._write(title, cells, kwargs["body"]["values"])
        self.writes.append(
            ("update", kwargs["range"], kwargs["valueInputOption"], kwargs["body"]["values"])
        )
        return _Exec()

    def batchUpdate(self, **kwargs):  # noqa: N802 - Google Sheets API の名前
        body = kwargs["body"]
        if "data" in body:
            for item in body["data"]:
                title, cells = _split_range(item["range"])
                self._write(title, cells, item["values"])
            self.writes.append(("values.batchUpdate", "data", body["data"]))
        else:
            self.writes.append(("batchUpdate", "requests", body["requests"]))
        return _Exec()

    # ── 表の読み書き ──────────────────────────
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
        start_row = int(match.group(2)) - 1 if match.group(2) else 0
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
    def set_cell(self, title: str, row: int, col: int, value) -> None:
        self._write(title, f"{_col_letter(col)}{row}", [[value]])

    def insert_log(self, index: int, row: list) -> None:
        self.tabs["処理管理"].insert(index, list(row))


def _col_letter(index: int) -> str:
    result = ""
    while True:
        result = chr(65 + index % 26) + result
        index = index // 26 - 1
        if index < 0:
            return result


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


def _last_log_row(fake: FakeSheets, index: int) -> list:
    append_writes = [write for write in fake.writes if write[0] == "append"]
    return append_writes[index][2][0]


class TestT16OneBatchGet:
    def test_find_available_rows_reads_once(self):
        fake = FakeSheets(occupied_rows=[["使用済み"]])
        cb = _client(fake)

        assert cb.find_available_rows(1) == [6]
        assert fake.batch_get_calls == 1
        assert fake.gets == []

    def test_reserve_rows_finds_and_verifies_with_one_batch_get_each(self):
        fake = FakeSheets()
        cb = _client(fake)

        reservations = cb.reserve_rows(
            count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0]
        )

        assert reservations[0][0] == 5
        assert fake.batch_get_calls == 2

    def test_batchget_httperror_is_raised_not_treated_as_empty(self):
        fake = FakeSheets()
        fake.batch_get_error = _http_error(403, "forbidden")
        cb = _client(fake)

        with pytest.raises(HttpError):
            cb.find_available_rows(1)
        with pytest.raises(HttpError):
            cb.reserve_rows(count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0])
        assert fake.batch_get_calls == 2

    def test_verification_read_error_is_raised_after_the_append(self):
        fake = FakeSheets()
        fake.batch_get_error = _http_error(403, "forbidden")
        fake.batch_get_error_after = 1
        cb = _client(fake)

        with pytest.raises(HttpError):
            cb.reserve_rows(count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0])

        assert fake.batch_get_calls == 2
        assert len([write for write in fake.writes if write[0] == "append"]) == 1

    def test_get_httperror_with_no_occupied_columns_is_raised(self):
        fake = FakeSheets()
        fake.get_error = _http_error(403, "forbidden")
        cb = _client(fake, SheetsConfig(occupied_check_columns=()))

        with pytest.raises(HttpError):
            cb.find_available_rows(1)
        with pytest.raises(HttpError):
            cb.reserve_rows(count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0])

    def test_empty_occupied_columns_reads_the_log_once_with_get(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(cashbook_row=6)])
        cb = _client(fake, SheetsConfig(occupied_check_columns=()))

        assert cb.find_available_rows(2) == [5, 7]
        assert fake.batch_get_calls == 0
        assert fake.gets == ["'処理管理'!A:Q"]

    def test_missing_values_key_in_the_occupied_range_is_empty(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(cashbook_row=5)])
        fake.missing_value_ranges.add("'入力用'!A5:C")
        cb = _client(fake)

        assert cb.find_available_rows(1) == [6]

    def test_missing_values_key_in_the_log_range_is_empty(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(cashbook_row=5)])
        fake.missing_value_ranges.add("'処理管理'!A:Q")
        cb = _client(fake)

        assert cb.find_available_rows(1) == [5]


MALFORMED_BATCH_GET_SHAPES = [
    {},  # valueRanges が無い
    {"valueRanges": {"not": "a list"}},  # リストでない
    {"valueRanges": []},  # 0 件
    {"valueRanges": [{"values": []}]},  # 1 件
    {"valueRanges": [{"values": []}, {"values": []}, {"values": []}]},  # 3 件
]


class TestT16MalformedBatchGet:
    """P11: batchGet が 2 つの範囲でなければ、空として進めず例外にする（L2）。"""

    @pytest.mark.parametrize("payload", MALFORMED_BATCH_GET_SHAPES)
    def test_find_available_rows_raises(self, payload):
        fake = FakeSheets()
        fake.batch_get_payloads[1] = payload
        cb = _client(fake)

        with pytest.raises(RuntimeError) as error:
            cb.find_available_rows(1)

        assert str(error.value) == _MALFORMED_BATCH_GET
        assert "!" not in str(error.value)

    @pytest.mark.parametrize("payload", MALFORMED_BATCH_GET_SHAPES)
    def test_reserve_rows_raises_on_the_first_read(self, payload):
        fake = FakeSheets()
        fake.batch_get_payloads[1] = payload
        cb = _client(fake)

        with pytest.raises(RuntimeError) as error:
            cb.reserve_rows(count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0])

        assert str(error.value) == _MALFORMED_BATCH_GET
        assert fake.writes == []

    @pytest.mark.parametrize("payload", MALFORMED_BATCH_GET_SHAPES)
    def test_reserve_rows_raises_on_a_malformed_verification_read(self, payload):
        fake = FakeSheets()
        fake.batch_get_payloads[2] = payload
        cb = _client(fake)

        with pytest.raises(RuntimeError) as error:
            cb.reserve_rows(count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0])

        assert str(error.value) == _MALFORMED_BATCH_GET
        # 行を覚えず、追記（処理管理の予約）以外の書きもしない
        assert cb._reservation_rows == {}
        assert [write for write in fake.writes if write[0] != "append"] == []
        assert len([write for write in fake.writes if write[0] == "append"]) == 1


class TestHelpersMatchTodaysReaders:
    def test_occupied_from_values_skips_short_and_empty_rows(self):
        fake = FakeSheets(occupied_rows=[["x"], [], ["", "y"], ["", "", ""], ["z"]])
        cb = _client(fake)

        assert cb._get_occupied_rows() == {5, 7, 9}
        assert cb._occupied_from_values(fake._read("'入力用'!A5:C")) == {5, 7, 9}

    def test_active_from_log_skips_short_rows_bad_rows_and_other_statuses(self):
        short = _log_row()[:6]
        bad_row = _log_row(cashbook_row="abc")
        other_status = _log_row(status=ProcessStatus.SUCCESS.value)
        first = _log_row(cashbook_row=10, reservation_id="r1")
        second = _log_row(
            cashbook_row=10,
            status=ProcessStatus.WRITTEN.value,
            reservation_id="r2",
        )
        log = [PROCESS_LOG_HEADERS, short, bad_row, other_status, first, second]
        fake = FakeSheets(log_rows=log)
        cb = _client(fake)

        expected = {
            10: [
                ActiveReservation(5, 10, "r1", ProcessStatus.RESERVED.value, first[4]),
                ActiveReservation(6, 10, "r2", ProcessStatus.WRITTEN.value, second[4]),
            ]
        }
        assert cb._active_from_log(log) == expected
        assert cb.get_active_reservations() == expected


class TestT17RememberedRows:
    def test_status_updates_write_the_verified_log_rows_without_reading(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(cashbook_row=50)])

        def hook(write_count: int) -> None:
            if write_count == 1:
                fake.insert_log(3, _log_row(cashbook_row=51, reservation_id="between"))
            elif write_count == 2:
                fake.insert_log(5, _log_row(cashbook_row=52, reservation_id="after"))

        fake.append_hook = hook
        cb = _client(fake)

        reservations = cb.reserve_rows(
            count=2, file_id="f1", file_name="a.jpg", receipt_indices=[0, 1]
        )
        first_rid, second_rid = reservations[0][1], reservations[1][1]

        assert cb._reservation_rows == {first_rid: 3, second_rid: 5}
        assert "other-rid" not in cb._reservation_rows
        assert "between" not in cb._reservation_rows
        assert "after" not in cb._reservation_rows

        gets_before = len(fake.gets)
        batch_gets_before = fake.batch_get_calls
        assert cb.update_reservation_status(first_rid, ProcessStatus.WRITTEN.value) is True
        assert cb.update_reservation_status(second_rid, ProcessStatus.SUCCESS.value) is True

        assert len(fake.gets) == gets_before
        assert fake.batch_get_calls == batch_gets_before
        assert fake.writes[-2] == (
            "update",
            "'処理管理'!F3",
            "RAW",
            [[ProcessStatus.WRITTEN.value]],
        )
        assert fake.writes[-1] == (
            "update",
            "'処理管理'!F5",
            "RAW",
            [[ProcessStatus.SUCCESS.value]],
        )

    def test_two_conflicts_leave_only_the_third_attempt_remembered(self):
        fake = FakeSheets()

        def hook(write_count: int) -> None:
            if write_count == 1:
                fake.set_cell("入力用", 5, 0, "使用済み")
            elif write_count == 2:
                fake.set_cell("入力用", 6, 0, "使用済み")

        fake.append_hook = hook
        cb = _client(fake)

        reservations = cb.reserve_rows(
            count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0]
        )
        expired_one = _last_log_row(fake, 0)[10]
        expired_two = _last_log_row(fake, 1)[10]
        final_rid = reservations[0][1]

        assert final_rid not in (expired_one, expired_two)
        assert expired_one not in cb._reservation_rows
        assert expired_two not in cb._reservation_rows
        assert cb._reservation_rows == {final_rid: 4}
        assert reservations[0][0] == 7

    def test_after_a_conflict_only_the_final_attempt_is_remembered(self):
        fake = FakeSheets()

        def hook(write_count: int) -> None:
            if write_count == 1:
                # 追記の直後に、ほかの実行が同じ出納帳の行を埋めた
                fake.set_cell("入力用", 5, 0, "使用済み")

        fake.append_hook = hook
        cb = _client(fake)

        reservations = cb.reserve_rows(
            count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0]
        )
        expired_rid = _last_log_row(fake, 0)[10]
        final_rid = reservations[0][1]

        assert final_rid != expired_rid
        assert expired_rid not in cb._reservation_rows
        assert cb._reservation_rows == {final_rid: 3}
        # 期限切れにした予約は、今までどおり読み直して F 列に書く
        expired_write = [
            write for write in fake.writes if write[0] == "update" and write[1] == "'処理管理'!F2"
        ]
        assert expired_write
        assert expired_write[0][3] == [[ProcessStatus.EXPIRED.value]]


class TestT18UnknownOrDuplicateIds:
    def test_unknown_id_is_read_and_searched(self):
        fake = FakeSheets(
            log_rows=[PROCESS_LOG_HEADERS, _log_row(cashbook_row=10, reservation_id="known")]
        )
        cb = _client(fake)

        assert cb.update_reservation_status("known", ProcessStatus.WRITTEN.value) is True

        assert fake.gets == ["'処理管理'!A:Q"]
        assert fake.writes[-1] == (
            "update",
            "'処理管理'!F2",
            "RAW",
            [[ProcessStatus.WRITTEN.value]],
        )

    def test_unknown_id_that_is_not_there_returns_false_without_writing(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(reservation_id="known")])
        cb = _client(fake)

        assert cb.update_reservation_status("missing", ProcessStatus.WRITTEN.value) is False
        assert fake.writes == []

    def test_duplicate_id_on_two_rows_is_not_remembered_and_the_first_match_is_written(self):
        fake = FakeSheets()

        def hook(write_count: int) -> None:
            if write_count == 1:
                fake.insert_log(2, list(_last_log_row(fake, 0)))

        fake.append_hook = hook
        cb = _client(fake)

        reservations = cb.reserve_rows(
            count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0]
        )
        rid = reservations[0][1]

        assert cb._reservation_rows == {}
        assert cb.update_reservation_status(rid, ProcessStatus.WRITTEN.value) is True
        assert fake.gets == ["'処理管理'!A:Q"]
        assert fake.writes[-1][1] == "'処理管理'!F2"

    def test_last_resort_after_three_conflicts_is_not_remembered(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(cashbook_row=10, reservation_id="other"),
            ]
        )
        cb = _client(fake)
        cb.find_available_rows = lambda count: [10]

        reservations = cb.reserve_rows(
            count=1, file_id="f1", file_name="a.jpg", receipt_indices=[0]
        )

        final_rid = reservations[0][1]
        assert final_rid not in cb._reservation_rows
        assert cb._reservation_rows == {}
        assert len([w for w in fake.writes if w[0] == "append"]) == 4


class TestT19OneItemTraffic:
    def test_two_reads_and_six_writes_in_the_same_order_as_today(self):
        fake = FakeSheets()
        fake.set_cell("入力用", 5, 0, "使用済み")
        # 科目の表（Q:R）は初回だけ読む。1 行目に置く。
        fake.tabs["入力用"][0] = [""] * 18
        fake.tabs["入力用"][0][16] = "401"
        fake.tabs["入力用"][0][17] = "消耗品費"
        cb = _client(fake)
        cb._account_code_cache = None

        reservations = cb.reserve_rows(
            count=1,
            file_id="f1",
            file_name="a.jpg",
            receipt_indices=[0],
            details={0: ReceiptDetails(date="2031-01-02", amount=1200, vendor="見本商店")},
        )
        row, rid = reservations[0]

        item = CorrectedItem(
            original=ReceiptItem(),
            date="2031-01-02",
            amount=1200,
            vendor="見本商店",
            description="見本の摘要",
            account="消耗品費",
            tax_category="課税仕入10%",
            is_expense=True,
        )
        cb.copy_formulas_to_row(row)
        cb.write_cashbook_row(row, item, "https://drive.google.com/file/d/f1/view")
        cb.update_reservation_status(rid, ProcessStatus.WRITTEN.value)
        cb.append_ai_log(AiLogRecord(timestamp="2031-01-02T10:00:00+09:00", file_id="f1"))
        cb.update_reservation_status(rid, ProcessStatus.SUCCESS.value)

        # 予約の読みは 2 回（空き行の batchGet と確かめの batchGet）だけ。
        assert fake.batch_get_calls == 2
        assert [write[0] for write in fake.writes] == [
            "append",
            "batchUpdate",
            "values.batchUpdate",
            "update",
            "append",
            "update",
        ]
        # シート ID と科目の表の初回の読みは別に数える。
        assert fake.meta_gets == 1
        assert fake.gets == ["'入力用'!Q1:R"]

        # 書く要求は今までと同じ順・同じ中身。
        assert fake.writes[0][1] == "'処理管理'!A:Q"
        reservation_row = fake.writes[0][2][0]
        assert reservation_row[6] == row
        assert reservation_row[10] == rid
        assert row == 6
        assert fake.writes[1][1] == "requests"
        assert len(fake.writes[1][2]) == 2  # D と N の数式の写し
        data_ranges = [entry["range"] for entry in fake.writes[2][2]]
        assert data_ranges == [
            "'入力用'!A6",
            "'入力用'!B6",
            "'入力用'!C6",
            "'入力用'!F6",
            "'入力用'!G6",
            "'入力用'!K6",
            "'入力用'!M6",
        ]
        assert fake.writes[3] == (
            "update",
            "'処理管理'!F2",
            "RAW",
            [[ProcessStatus.WRITTEN.value]],
        )
        assert fake.writes[4][1] == "'AI詳細ログ'!A:Q"
        assert fake.writes[5] == (
            "update",
            "'処理管理'!F2",
            "RAW",
            [[ProcessStatus.SUCCESS.value]],
        )
