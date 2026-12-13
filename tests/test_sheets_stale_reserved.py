"""T1〜T27: 状態が書けなかった予約で同じ明細を二重に記帳しない。

仕様 `docs/spec_stale_reserved.md` §5・§7。Sheets はメモリ上の偽物で、
ネットワークは使わない。値はすべて架空のもの。
"""

import json
import re
from unittest.mock import MagicMock

import pytest
from googleapiclient.errors import HttpError
from hypothesis import given
from hypothesis import strategies as st

from src.config import SheetsConfig
from src.models import CorrectedItem, DriveFile, ProcessStatus, ReceiptItem
from src.sheets.client import (
    _MALFORMED_BATCH_GET,
    _PL_CASHBOOK_ROW,
    _PL_STATUS,
    PROCESS_LOG_HEADERS,
    CashbookClient,
    ReservationStatusError,
    RowWrite,
)

_OLD = "2020-01-01T09:00:00+09:00"
_YOUNG = "2999-01-01T00:00:00+09:00"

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


def _link(file_id: str) -> str:
    return DriveFile(file_id=file_id, file_name="", mime_type="", folder_id="").drive_link


def _log_row(
    *,
    file_id="file-aaa",
    receipt_index=0,
    cashbook_row=5,
    status: str = ProcessStatus.RESERVED.value,
    reservation_id: str = "rid-aaa",
    processed_at: str = _OLD,
) -> list:
    row = [""] * 17
    row[0] = file_id
    row[1] = "sample.jpg"
    row[2] = receipt_index
    row[4] = processed_at
    row[5] = status
    row[6] = cashbook_row
    row[10] = reservation_id
    return row


class FakeSheets:
    """CashbookClient が使う範囲だけを真似る、メモリ上の表。"""

    def __init__(self, *, log_rows=None):
        self.tabs: dict[str, list[list]] = {
            "入力用": [[], [], [], []],
            "処理管理": [list(PROCESS_LOG_HEADERS)],
            "AI詳細ログ": [],
        }
        if log_rows is not None:
            self.tabs["処理管理"] = [list(row) for row in log_rows]
        self.get_calls = 0
        self.gets: list[str] = []
        self.get_pages: list[list[list]] = []
        self.get_error: Exception | None = None
        self.batch_get_calls = 0
        self.batch_get_ranges: list[list[str]] = []
        self.batch_get_error: Exception | None = None
        self.batch_get_payloads: dict[int, dict] = {}
        self.meta_gets = 0
        self.writes: list[tuple] = []

    # ── 読み ──────────────────────────────────
    def spreadsheets(self):
        return self

    def values(self):
        return self

    def get(self, **kwargs):
        if "range" not in kwargs:
            self.meta_gets += 1
            return _Exec(
                {
                    "sheets": [
                        {"properties": {"title": title, "sheetId": index}}
                        for index, title in enumerate(self.tabs)
                    ]
                }
            )
        self.get_calls += 1
        rng = kwargs["range"]
        self.gets.append(rng)
        if self.get_error is not None:
            raise self.get_error
        if self.get_pages:
            return _Exec({"values": self.get_pages.pop(0)})
        return _Exec({"values": self._read(rng)})

    def batchGet(self, **kwargs):  # noqa: N802 - Google Sheets API の名前
        self.batch_get_calls += 1
        ranges = list(kwargs["ranges"])
        self.batch_get_ranges.append(ranges)
        if self.batch_get_error is not None:
            raise self.batch_get_error
        if self.batch_get_calls in self.batch_get_payloads:
            return _Exec(self.batch_get_payloads[self.batch_get_calls])
        return _Exec({"valueRanges": [{"values": self._read(rng)} for rng in ranges]})

    # ── 書き ──────────────────────────────────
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
    def set_cell(self, title: str, row: int, col: int, value) -> None:
        self._write(title, f"{_col_letter(col)}{row}", [[value]])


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


def _item() -> CorrectedItem:
    return CorrectedItem(
        original=ReceiptItem(),
        date="2031-01-02",
        amount=1200,
        vendor="見本商店",
        description="見本の摘要",
        account="消耗品費",
        tax_category="課税仕入10%",
        is_expense=True,
    )


def _write(row: int, rid: str) -> tuple[int, str, RowWrite]:
    return (row, rid, RowWrite(kind="item", file_link=_link("file-aaa"), item=_item()))


def _batch_updates(fake: FakeSheets) -> list[list[dict]]:
    return [write[2] for write in fake.writes if write[0] == "values.batchUpdate"]


# ================================================================
# T1〜T5: update_reservation_status（仕様 §5.3）
# ================================================================


class TestT1ToT5UpdateReservationStatus:
    def test_t1_a_read_error_is_raised_and_nothing_is_written(self):
        fake = FakeSheets()
        fake.get_error = _http_error(500)
        cb = _client(fake)

        with pytest.raises(HttpError):
            cb.update_reservation_status("rid-aaa", ProcessStatus.WRITTEN.value)

        assert fake.get_calls >= 1
        assert fake.writes == []

    def test_t2_found_on_the_second_read_writes_once(self):
        fake = FakeSheets()
        fake.get_pages = [
            [list(PROCESS_LOG_HEADERS), _log_row(reservation_id="other-rid")],
            [list(PROCESS_LOG_HEADERS), _log_row(reservation_id="rid-aaa")],
        ]
        cb = _client(fake)

        assert cb.update_reservation_status("rid-aaa", ProcessStatus.WRITTEN.value) is True

        assert fake.get_calls == 2
        assert fake.writes == [("update", "'処理管理'!F2", "RAW", [[ProcessStatus.WRITTEN.value]])]

    def test_t3_missing_twice_returns_false_after_two_reads_without_the_id(
        self, caplog, monkeypatch
    ):
        from src.sheets import client as client_module

        monkeypatch.setattr(client_module.logger, "propagate", True)
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(reservation_id="other-rid")])
        cb = _client(fake)

        with caplog.at_level("ERROR", logger="receipt_ocr"):
            assert (
                cb.update_reservation_status("rid-secret-aaa", ProcessStatus.WRITTEN.value) is False
            )

        assert fake.get_calls == 2
        assert fake.writes == []
        lines = [
            record
            for record in caplog.records
            if getattr(record, "step", None) == "reservation_status_missing"
        ]
        assert len(lines) == 1
        assert "rid-secret-aaa" not in lines[0].getMessage()

    def test_t4_a_remembered_row_writes_without_reading(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row()])
        cb = _client(fake)
        cb._reservation_rows = {"rid-aaa": 7}

        assert cb.update_reservation_status("rid-aaa", ProcessStatus.WRITTEN.value) is True

        assert fake.get_calls == 0
        assert fake.writes == [("update", "'処理管理'!F7", "RAW", [[ProcessStatus.WRITTEN.value]])]

    def test_t5_found_on_the_first_read_reads_once(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row()])
        cb = _client(fake)

        assert cb.update_reservation_status("rid-aaa", ProcessStatus.WRITTEN.value) is True

        assert fake.get_calls == 1
        assert fake.writes == [("update", "'処理管理'!F2", "RAW", [[ProcessStatus.WRITTEN.value]])]


# ================================================================
# T6〜T8: write_rows_and_mark_written（仕様 §5.4）
# ================================================================


class TestT6ToT8WriteRowsAndMarkWritten:
    def test_t6_a_missing_reservation_stops_before_any_cashbook_value(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(reservation_id="other-rid")])
        cb = _client(fake)

        with pytest.raises(ReservationStatusError):
            cb.write_rows_and_mark_written([_write(5, "rid-missing")])

        assert fake.get_calls == 2
        assert fake.writes == []
        assert fake.tabs["入力用"] == [[], [], [], []]

    def test_t7_no_written_is_sent_when_a_second_id_is_missing(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(reservation_id="rid-first")])
        cb = _client(fake)

        with pytest.raises(ReservationStatusError):
            cb.write_rows_and_mark_written([_write(5, "rid-first"), _write(6, "rid-second")])

        # 1 つ目の `written` も書かない（状態と行の値は同じ 1 回。§10.2）。
        assert fake.get_calls == 2
        assert fake.writes == []
        assert fake.tabs["入力用"] == [[], [], [], []]

    def test_t8_the_exception_message_has_no_reservation_id(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(reservation_id="other-rid")])
        cb = _client(fake)

        with pytest.raises(ReservationStatusError) as error:
            cb.write_rows_and_mark_written([_write(5, "rid-missing")])

        assert "rid-missing" not in str(error.value)


# ================================================================
# T9〜T15: _written_reserved_rows（仕様 §5.5.2）
# ================================================================


class TestT9ToT15WrittenReservedRows:
    def test_t9_a_matching_link_promotes_even_when_young_or_unreadable(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(cashbook_row=5, processed_at=_YOUNG),
            _log_row(cashbook_row=6, processed_at="読めない"),
        ]
        links = {5: _link("file-aaa"), 6: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == {2, 3}

    def test_t10_an_empty_cashbook_row_is_not_promoted(self):
        values = [PROCESS_LOG_HEADERS, _log_row(cashbook_row=5)]

        assert CashbookClient._written_reserved_rows(values, {}) == set()

    def test_t11_a_different_link_or_a_longer_file_id_is_not_promoted(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5),
            _log_row(file_id="file-aaa", cashbook_row=6),
            _log_row(file_id="file-aaa", cashbook_row=7),
        ]
        links = {
            5: _link("file-bbb"),
            6: f" {_link('file-aaa')} ",
            7: _link("file-aaa-extra"),
        }

        assert CashbookClient._written_reserved_rows(values, links) == set()

    def test_t11_the_reader_strips_spaces_but_not_extra_characters(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-space"),
                _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-extra"),
            ]
        )
        # 読みは前後の空白を除くので、空白だけの違いは同じリンクと見る（書き済み）。
        fake.set_cell("入力用", 5, 0, f"  {_link('file-aaa')}  ")
        # 空白でない余分な字は別のリンクと見る（拾わない）。
        fake.set_cell("入力用", 6, 0, f"x{_link('file-aaa')}")
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 1

        assert fake.tabs["処理管理"][1][5] == ProcessStatus.WRITTEN.value
        assert fake.tabs["処理管理"][2][5] == ProcessStatus.EXPIRED.value

    def test_t12_two_reserved_rows_on_the_same_cashbook_row_are_not_promoted(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
            _log_row(file_id="file-bbb", cashbook_row=5, reservation_id="rid-2"),
        ]

        assert CashbookClient._written_reserved_rows(values, {5: _link("file-aaa")}) == set()

    def test_t12_a_reserved_and_a_written_row_on_the_same_row_are_not_promoted(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
            _log_row(
                file_id="file-bbb",
                cashbook_row=5,
                status=ProcessStatus.WRITTEN.value,
                reservation_id="rid-2",
            ),
        ]

        assert CashbookClient._written_reserved_rows(values, {5: _link("file-aaa")}) == set()

    def test_t12_expired_and_error_rows_do_not_count_as_active(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
            _log_row(
                file_id="file-bbb",
                cashbook_row=5,
                status=ProcessStatus.EXPIRED.value,
                reservation_id="rid-2",
            ),
            _log_row(
                file_id="file-ccc",
                cashbook_row=5,
                status=ProcessStatus.ERROR.value,
                reservation_id="rid-3",
            ),
        ]

        assert CashbookClient._written_reserved_rows(values, {5: _link("file-aaa")}) == {2}

    def test_t13_links_none_returns_an_empty_set(self):
        values = [PROCESS_LOG_HEADERS, _log_row()]

        assert CashbookClient._written_reserved_rows(values, None) == set()

    def test_t14_bad_cells_are_skipped_without_an_exception(self):
        short = _log_row()[:6]
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="", cashbook_row=5),
            _log_row(file_id="file-aaa", cashbook_row="abc"),
            short,
        ]

        assert CashbookClient._written_reserved_rows(values, {5: _link("")}) == set()

    @pytest.mark.parametrize(
        "status",
        [
            ProcessStatus.WRITTEN.value,
            ProcessStatus.ERROR.value,
            ProcessStatus.EXPIRED.value,
            ProcessStatus.SUCCESS.value,
        ],
    )
    def test_t15_non_reserved_statuses_are_not_promoted(self, status):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5, status=status),
        ]

        assert CashbookClient._written_reserved_rows(values, {5: _link("file-aaa")}) == set()


_STATUSES = st.sampled_from(
    [
        ProcessStatus.RESERVED.value,
        ProcessStatus.WRITTEN.value,
        ProcessStatus.SUCCESS.value,
        ProcessStatus.LOW_CONFIDENCE.value,
        ProcessStatus.MANUAL_ENTRY.value,
        ProcessStatus.EXPIRED.value,
        ProcessStatus.ERROR.value,
        ProcessStatus.DUPLICATE.value,
        "",
    ]
)
_FILE_ID_CANDIDATES = st.sampled_from(["file-aaa", "file-bbb", "file-aaa-extra", "", None])
_CASHBOOK_ROW_CANDIDATES = st.one_of(
    st.integers(min_value=0, max_value=9),
    st.just("abc"),
    st.none(),
)
_LINK_CANDIDATES = st.sampled_from(
    [_link("file-aaa"), _link("file-bbb"), _link("file-aaa-extra"), "", "別のリンク"]
)


def _row_from_candidates(file_id, cashbook_row, status) -> list:
    row = [""] * 17
    row[0] = file_id
    row[2] = 0
    row[5] = status
    row[6] = cashbook_row
    row[10] = "rid"
    return row


_ROWS = st.lists(
    st.one_of(
        st.builds(
            _row_from_candidates,
            file_id=_FILE_ID_CANDIDATES,
            cashbook_row=_CASHBOOK_ROW_CANDIDATES,
            status=_STATUSES,
        ),
        st.lists(st.one_of(st.none(), st.text(max_size=8)), max_size=6),
    ),
    max_size=5,
)
_LINKS = st.one_of(
    st.none(),
    st.dictionaries(
        st.integers(min_value=0, max_value=9),
        _LINK_CANDIDATES,
        max_size=5,
    ),
)

_DONE_WITH_ROW_AT = {
    ProcessStatus.SUCCESS.value,
    ProcessStatus.LOW_CONFIDENCE.value,
    ProcessStatus.MANUAL_ENTRY.value,
    ProcessStatus.WRITTEN.value,
}
_ACTIVE_AT = {ProcessStatus.RESERVED.value, ProcessStatus.WRITTEN.value}


def _file_id_of(row) -> str:
    if not row:
        return ""
    return "" if row[0] is None else str(row[0]).strip()


def _cashbook_row_of(row):
    if len(row) <= _PL_CASHBOOK_ROW:
        return None
    try:
        return int(row[_PL_CASHBOOK_ROW])
    except (TypeError, ValueError):
        return None


class TestT9PropertyWrittenReservedRows:
    @given(rows=_ROWS, links=_LINKS)
    def test_t9_every_promoted_row_meets_every_condition(self, rows, links):
        values = [list(PROCESS_LOG_HEADERS)] + [list(row) for row in rows]

        result = CashbookClient._written_reserved_rows(values, links)

        if links is None:
            assert result == set()
            return
        # 戻りの各行について、§5.5.2 と §10.1 の条件を 1 つずつ確かめる。
        for sheet_row in result:
            row = values[sheet_row - 1]
            assert len(row) > _PL_STATUS
            assert row[_PL_STATUS] == ProcessStatus.RESERVED.value
            file_id = _file_id_of(row)
            assert file_id
            cashbook_row = _cashbook_row_of(row)
            assert cashbook_row is not None
            active = [
                other
                for other in values[1:]
                if len(other) > _PL_CASHBOOK_ROW
                and other[_PL_STATUS] in _ACTIVE_AT
                and _cashbook_row_of(other) == cashbook_row
            ]
            assert len(active) == 1
            assert links.get(cashbook_row) == _link(file_id)
            for done in values[1:]:
                if len(done) <= _PL_CASHBOOK_ROW:
                    continue
                if done[_PL_STATUS] not in _DONE_WITH_ROW_AT:
                    continue
                if _file_id_of(done) != file_id:
                    continue
                done_row = _cashbook_row_of(done)
                # G 列が読めない記録は「行を持つ済みの記録」に数えない（§10.1）。
                if done_row is None:
                    continue
                assert links.get(done_row) == _link(file_id)
            # §10.5: 同じファイルの、リンクを持たない `reserved` の最小行より
            # 後ろの `reserved` は書き済みにしない。
            unlinked: list[int] = []
            for other in values[1:]:
                if len(other) <= _PL_STATUS:
                    continue
                if other[_PL_STATUS] != ProcessStatus.RESERVED.value:
                    continue
                if _file_id_of(other) != file_id:
                    continue
                other_row = _cashbook_row_of(other)
                if other_row is None:
                    continue
                if links.get(other_row) != _link(file_id):
                    unlinked.append(other_row)
            if unlinked:
                assert cashbook_row <= min(unlinked)


# ================================================================
# T28〜T31: 行がずれたファイルは拾わない（仕様 §10.1）
# ================================================================


class TestT28ToT31ShiftedRows:
    def test_t28_a_done_record_keeps_its_own_link(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(
                file_id="file-aaa",
                cashbook_row=5,
                status=ProcessStatus.SUCCESS.value,
                reservation_id="rid-done",
            ),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-res"),
        ]
        links = {5: _link("file-aaa"), 6: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == {3}

    @pytest.mark.parametrize("done_link", [None, _link("file-bbb")])
    def test_t29_a_done_record_without_its_link_blocks_only_that_file(self, done_link):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(
                file_id="file-aaa",
                cashbook_row=5,
                status=ProcessStatus.SUCCESS.value,
                reservation_id="rid-done",
            ),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-aaa"),
            _log_row(file_id="file-bbb", cashbook_row=7, reservation_id="rid-bbb"),
        ]
        links = {6: _link("file-aaa"), 7: _link("file-bbb")}
        if done_link is not None:
            links[5] = done_link

        assert CashbookClient._written_reserved_rows(values, links) == {4}

    def test_t30_records_without_a_row_or_with_another_status_are_not_counted(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(
                file_id="file-aaa",
                cashbook_row=5,
                status=ProcessStatus.EXPIRED.value,
                reservation_id="rid-1",
            ),
            _log_row(
                file_id="file-aaa",
                cashbook_row=5,
                status=ProcessStatus.ERROR.value,
                reservation_id="rid-2",
            ),
            _log_row(
                file_id="file-aaa",
                cashbook_row=5,
                status=ProcessStatus.DUPLICATE.value,
                reservation_id="rid-3",
            ),
            _log_row(
                file_id="file-aaa",
                cashbook_row="読めない",
                status=ProcessStatus.SUCCESS.value,
                reservation_id="rid-4",
            ),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-5"),
        ]

        assert CashbookClient._written_reserved_rows(values, {6: _link("file-aaa")}) == {6}

    def test_t31_the_audit_scene_is_not_promoted_and_expires_when_old(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(
                file_id="file-aaa",
                cashbook_row=5,
                status=ProcessStatus.SUCCESS.value,
                reservation_id="rid-done",
            ),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-res"),
        ]
        links = {6: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == set()

        fake = FakeSheets(log_rows=values)
        fake.set_cell("入力用", 6, 0, _link("file-aaa"))
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 1
        assert fake.tabs["処理管理"][2][5] == ProcessStatus.EXPIRED.value


# ================================================================
# T37〜T41: リンクの無い行より後ろは拾わない（仕様 §10.5）
# ================================================================


class TestT37ToT41UnlinkedGap:
    def test_t37_the_reaudit_scene_is_not_promoted_and_expires_when_old(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-2"),
        ]
        links = {6: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == set()

        fake = FakeSheets(log_rows=values)
        fake.set_cell("入力用", 6, 0, _link("file-aaa"))
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 2
        assert fake.tabs["処理管理"][1][5] == ProcessStatus.EXPIRED.value
        assert fake.tabs["処理管理"][2][5] == ProcessStatus.EXPIRED.value

    def test_t38_a_link_on_the_smaller_row_only_promotes_that_row(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-2"),
        ]
        links = {5: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == {2}

    def test_t39_rows_after_the_first_gap_are_not_promoted(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-2"),
            _log_row(file_id="file-aaa", cashbook_row=7, reservation_id="rid-3"),
        ]
        links = {5: _link("file-aaa"), 7: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == {2}

    def test_t40_another_files_gap_does_not_affect_this_file(self):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(file_id="file-bbb", cashbook_row=4, reservation_id="rid-bbb"),
            _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-a1"),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-a2"),
        ]
        links = {5: _link("file-aaa"), 6: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == {3, 4}

    @pytest.mark.parametrize(
        "done_status",
        [
            ProcessStatus.MANUAL_ENTRY.value,
            ProcessStatus.LOW_CONFIDENCE.value,
            ProcessStatus.WRITTEN.value,
        ],
    )
    def test_t41_a_done_record_without_its_link_stops_the_file(self, done_status):
        values = [
            PROCESS_LOG_HEADERS,
            _log_row(
                file_id="file-aaa",
                cashbook_row=5,
                status=done_status,
                reservation_id="rid-done",
            ),
            _log_row(file_id="file-aaa", cashbook_row=6, reservation_id="rid-res"),
        ]
        links = {6: _link("file-aaa")}

        assert CashbookClient._written_reserved_rows(values, links) == set()


# ================================================================
# T16〜T26: cleanup_stale_reservations（仕様 §5.5.3）
# ================================================================


class TestT16ToT21CleanupWrites:
    def test_t16_a_young_promoted_row_becomes_written_and_processed(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(processed_at=_YOUNG)])
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 0

        assert fake.tabs["処理管理"][1][5] == ProcessStatus.WRITTEN.value
        assert "file-aaa:0" in cb.get_processed_keys()
        assert len(_batch_updates(fake)) == 1

    def test_t17_an_old_promoted_row_becomes_written_then_success(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(processed_at=_OLD)])
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 0
        assert fake.tabs["処理管理"][1][5] == ProcessStatus.WRITTEN.value

        assert cb.recover_stale_written() == 1
        assert fake.tabs["処理管理"][1][5] == ProcessStatus.SUCCESS.value

    def test_t18_an_empty_row_expires_only_after_the_ttl(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(cashbook_row=5, processed_at=_OLD, reservation_id="rid-old"),
                _log_row(cashbook_row=6, processed_at=_YOUNG, reservation_id="rid-young"),
            ]
        )
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 1

        assert fake.tabs["処理管理"][1][5] == ProcessStatus.EXPIRED.value
        assert fake.tabs["処理管理"][2][5] == ProcessStatus.RESERVED.value

    def test_t19_a_different_link_expires_only_after_the_ttl(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(cashbook_row=5, processed_at=_OLD, reservation_id="rid-old"),
                _log_row(cashbook_row=6, processed_at=_YOUNG, reservation_id="rid-young"),
            ]
        )
        fake.set_cell("入力用", 5, 0, _link("file-other"))
        fake.set_cell("入力用", 6, 0, _link("file-other"))
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 1

        assert fake.tabs["処理管理"][1][5] == ProcessStatus.EXPIRED.value
        assert fake.tabs["処理管理"][2][5] == ProcessStatus.RESERVED.value

    def test_t20_promotions_and_expirations_are_one_request_in_row_order(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
                _log_row(file_id="file-bbb", cashbook_row=7, reservation_id="rid-2"),
                _log_row(file_id="file-ccc", cashbook_row=8, reservation_id="rid-3"),
            ]
        )
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        fake.set_cell("入力用", 8, 0, _link("file-other"))
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 2

        updates = _batch_updates(fake)
        assert len(updates) == 1
        assert [entry["range"] for entry in updates[0]] == [
            "'処理管理'!F2",
            "'処理管理'!F3",
            "'処理管理'!F4",
        ]
        assert [entry["values"] for entry in updates[0]] == [
            [[ProcessStatus.WRITTEN.value]],
            [[ProcessStatus.EXPIRED.value]],
            [[ProcessStatus.EXPIRED.value]],
        ]

    def test_t21_nothing_to_do_sends_nothing(self):
        fake = FakeSheets()
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 0

        assert fake.batch_get_calls == 1
        assert fake.writes == []

    def test_two_active_reservations_on_the_same_row_expire_together(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
                _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-2"),
            ]
        )
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        cb = _client(fake)

        assert cb.cleanup_stale_reservations() == 2

        assert fake.tabs["処理管理"][1][5] == ProcessStatus.EXPIRED.value
        assert fake.tabs["処理管理"][2][5] == ProcessStatus.EXPIRED.value
        assert len(_batch_updates(fake)) == 1


class TestT22ToT26CleanupReadsAndSafety:
    def test_t22_a_failed_batch_get_is_raised_and_nothing_is_written(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row()])
        fake.batch_get_error = _http_error(403)
        cb = _client(fake)

        with pytest.raises(HttpError):
            cb.cleanup_stale_reservations()

        assert fake.writes == []

    def test_t22_a_malformed_batch_get_raises(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row()])
        fake.batch_get_payloads[1] = {"valueRanges": [{"values": []}]}
        cb = _client(fake)

        with pytest.raises(RuntimeError) as error:
            cb.cleanup_stale_reservations()

        assert str(error.value) == _MALFORMED_BATCH_GET
        assert fake.writes == []

    @pytest.mark.parametrize(
        "config",
        [
            SheetsConfig(cashbook_column_map={"日付": 1}),
            SheetsConfig(cashbook_column_map={"ファイルリンク": True}),
            SheetsConfig(cashbook_column_map={"ファイルリンク": -1}),
            SheetsConfig(protected_columns=(0,)),
        ],
    )
    def test_t23_an_uncheckable_link_column_reads_the_log_once(self, config):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row(processed_at=_OLD)])
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        cb = _client(fake, config)

        assert cb.cleanup_stale_reservations() == 1

        assert fake.get_calls == 1
        assert fake.gets == ["'処理管理'!A:Q"]
        assert fake.batch_get_calls == 0
        assert fake.tabs["処理管理"][1][5] == ProcessStatus.EXPIRED.value

    def test_t24_one_batch_get_of_the_link_column_and_the_log(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row()])
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        cb = _client(fake)

        cb.cleanup_stale_reservations()

        assert fake.batch_get_calls == 1
        assert fake.batch_get_ranges == [["'入力用'!A5:A", "'処理管理'!A:Q"]]
        assert fake.get_calls == 0

    def test_t25_the_write_guard_is_checked_before_any_read(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row()])
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        cb = _client(fake)

        def guard() -> None:
            raise RuntimeError("名乗りがありません")

        cb.set_write_guard(guard)

        with pytest.raises(RuntimeError, match="名乗り"):
            cb.cleanup_stale_reservations()

        assert fake.batch_get_calls == 0
        assert fake.get_calls == 0
        assert fake.writes == []

    def test_t25_the_cashbook_tab_is_not_changed(self):
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(file_id="file-aaa", cashbook_row=5, reservation_id="rid-1"),
                _log_row(file_id="file-bbb", cashbook_row=7, reservation_id="rid-2"),
            ]
        )
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        before = [list(row) for row in fake.tabs["入力用"]]
        cb = _client(fake)

        cb.cleanup_stale_reservations()

        assert fake.tabs["入力用"] == before

    def test_t26_the_logs_do_not_contain_ids_or_links(self, caplog, monkeypatch):
        from src.sheets import client as client_module

        monkeypatch.setattr(client_module.logger, "propagate", True)
        file_id = "file-secret-aaa"
        reservation_id = "rid-secret-aaa"
        fake = FakeSheets(
            log_rows=[
                PROCESS_LOG_HEADERS,
                _log_row(file_id=file_id, cashbook_row=5, reservation_id=reservation_id),
                _log_row(
                    file_id="file-secret-bbb",
                    cashbook_row=7,
                    reservation_id="rid-secret-bbb",
                ),
            ]
        )
        fake.set_cell("入力用", 5, 0, _link(file_id))
        cb = _client(fake)

        with caplog.at_level("INFO", logger="receipt_ocr"):
            assert cb.cleanup_stale_reservations() == 1

        assert caplog.records
        for record in caplog.records:
            message = record.getMessage()
            assert file_id not in message
            assert reservation_id not in message
            assert "https://drive.google.com" not in message


# ================================================================
# T32〜T36: 覚えの無い予約 ID も同じ 1 回で書く（仕様 §10.2）
# ================================================================


class TestT32ToT36FindReservationRows:
    def _fake(self, *reservation_ids: str) -> FakeSheets:
        log_rows = [PROCESS_LOG_HEADERS]
        for index, rid in enumerate(reservation_ids):
            log_rows.append(
                _log_row(file_id=f"file-{rid}", cashbook_row=5 + index, reservation_id=rid)
            )
        return FakeSheets(log_rows=log_rows)

    def test_t32_two_unknown_ids_are_one_read_and_one_write_in_writes_order(self):
        fake = self._fake("rid-a", "rid-b")
        cb = _client(fake)

        cb.write_rows_and_mark_written([_write(5, "rid-a"), _write(6, "rid-b")])

        assert fake.get_calls == 1
        assert [write[0] for write in fake.writes] == ["values.batchUpdate"]
        data = _batch_updates(fake)[0]
        assert data[:2] == [
            {"range": "'処理管理'!F2", "values": [[ProcessStatus.WRITTEN.value]]},
            {"range": "'処理管理'!F3", "values": [[ProcessStatus.WRITTEN.value]]},
        ]
        assert all(not item["range"].startswith("'処理管理'!F") for item in data[2:])
        assert fake.tabs["処理管理"][1][5] == ProcessStatus.WRITTEN.value
        assert fake.tabs["処理管理"][2][5] == ProcessStatus.WRITTEN.value
        assert fake.tabs["入力用"][4] and fake.tabs["入力用"][5]

    def test_t33_a_missing_second_id_writes_nothing(self):
        fake = self._fake("rid-a")
        cb = _client(fake)

        with pytest.raises(ReservationStatusError):
            cb.write_rows_and_mark_written([_write(5, "rid-a"), _write(6, "rid-missing")])

        assert fake.get_calls == 2
        assert fake.writes == []
        assert fake.tabs["入力用"] == [[], [], [], []]

    def test_t34_remembered_and_unknown_ids_are_written_in_writes_order(self):
        fake = self._fake("rid-unknown", "rid-known")
        cb = _client(fake)
        # 覚えている行は、処理管理の実際の行（3）と違う 4 でもその行へ書く。
        cb._reservation_rows = {"rid-known": 4}

        cb.write_rows_and_mark_written([_write(5, "rid-unknown"), _write(6, "rid-known")])

        assert fake.get_calls == 1
        data = _batch_updates(fake)[0]
        assert data[:2] == [
            {"range": "'処理管理'!F2", "values": [[ProcessStatus.WRITTEN.value]]},
            {"range": "'処理管理'!F4", "values": [[ProcessStatus.WRITTEN.value]]},
        ]

    def test_t35_a_read_error_is_raised_and_nothing_is_written(self):
        fake = self._fake("rid-a")
        fake.get_error = _http_error(500)
        cb = _client(fake)

        with pytest.raises(HttpError):
            cb.write_rows_and_mark_written([_write(5, "rid-a")])

        assert fake.get_calls >= 1
        assert fake.writes == []

    def test_t36_a_reservation_found_on_the_second_read_is_written(self):
        fake = FakeSheets()
        fake.get_pages = [
            [list(PROCESS_LOG_HEADERS), _log_row(reservation_id="other-rid")],
            [list(PROCESS_LOG_HEADERS), _log_row(reservation_id="rid-a")],
        ]
        cb = _client(fake)

        cb.write_rows_and_mark_written([_write(5, "rid-a")])

        assert fake.get_calls == 2
        data = _batch_updates(fake)[0]
        assert data[0] == {
            "range": "'処理管理'!F2",
            "values": [[ProcessStatus.WRITTEN.value]],
        }
        assert fake.tabs["処理管理"][1][5] == ProcessStatus.WRITTEN.value
        assert fake.tabs["入力用"][4]


# ================================================================
# T27: 通し（仕様 §7）
# ================================================================


class TestT27EndToEnd:
    def test_t27_a_promoted_row_is_processed_and_not_reused(self):
        fake = FakeSheets(log_rows=[PROCESS_LOG_HEADERS, _log_row()])
        fake.set_cell("入力用", 5, 0, _link("file-aaa"))
        cb = _client(fake)

        assert "file-aaa:0" not in cb.get_processed_keys()
        assert cb.cleanup_stale_reservations() == 0
        # 拾い直しが無ければ、ここは expired になり、下の印も付かない。
        assert fake.tabs["処理管理"][1][5] == ProcessStatus.WRITTEN.value
        assert cb.recover_stale_written() == 1
        assert "file-aaa:0" in cb.get_processed_keys()
        assert cb.find_available_rows(1) == [6]
