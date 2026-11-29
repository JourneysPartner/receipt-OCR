"""T15: Sheets の回数制限・5xx の送り直し（仕様 §7.1・P13）。

`sleep` と `jitter` は偽物。ネットワークは使わない。
"""

import json
from unittest.mock import MagicMock

import pytest
from googleapiclient.errors import HttpError

from src.config import SheetsConfig
from src.models import AiLogRecord, ProcessRecord, ProcessStatus, ReceiptDetails
from src.sheets.client import CashbookClient, _execute


def _http_error(status: int, reason: str = "backendError") -> HttpError:
    resp = MagicMock()
    resp.status = status
    resp.reason = reason
    body = {"error": {"message": reason, "errors": [{"reason": reason}]}}
    return HttpError(resp, json.dumps(body).encode("utf-8"))


class _Request:
    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = 0

    def execute(self):
        self.calls += 1
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def _run(outcomes, *, idempotent: bool):
    request = _Request(outcomes)
    sleep = MagicMock()
    result = _execute(request, idempotent=idempotent, sleep=sleep, jitter=lambda: 0.0)
    return request, sleep, result


class TestExecuteRetry:
    def test_429_is_retried_even_for_an_append(self):
        request, sleep, result = _run([_http_error(429), {"ok": True}], idempotent=False)

        assert result == {"ok": True}
        assert request.calls == 2
        sleep.assert_called_once_with(2.0)

    def test_403_with_ratelimitexceeded_is_retried(self):
        request, sleep, _ = _run(
            [_http_error(403, "rateLimitExceeded"), {"ok": True}], idempotent=True
        )

        assert request.calls == 2
        sleep.assert_called_once_with(2.0)

    def test_plain_403_is_raised_at_once(self):
        request = _Request([_http_error(403, "forbidden")])
        sleep = MagicMock()

        with pytest.raises(HttpError):
            _execute(request, idempotent=True, sleep=sleep, jitter=lambda: 0.0)

        assert request.calls == 1
        sleep.assert_not_called()

    def test_503_is_retried_only_when_idempotent(self):
        request, sleep, result = _run([_http_error(503), {"ok": True}], idempotent=True)
        assert result == {"ok": True}
        assert request.calls == 2
        sleep.assert_called_once_with(2.0)

        request = _Request([_http_error(503)])
        sleep = MagicMock()
        with pytest.raises(HttpError):
            _execute(request, idempotent=False, sleep=sleep, jitter=lambda: 0.0)
        assert request.calls == 1
        sleep.assert_not_called()

    def test_six_429s_end_with_the_error_and_six_executes(self):
        request = _Request([_http_error(429) for _ in range(6)])
        sleep = MagicMock()

        with pytest.raises(HttpError):
            _execute(request, idempotent=True, sleep=sleep, jitter=lambda: 0.0)

        assert request.calls == 6
        assert [c.args[0] for c in sleep.call_args_list] == [2.0, 4.0, 8.0, 16.0, 32.0]

    def test_non_httperror_is_not_retried(self):
        request = _Request([ValueError("sample transport error")])
        sleep = MagicMock()

        with pytest.raises(ValueError):
            _execute(request, idempotent=True, sleep=sleep, jitter=lambda: 0.0)

        assert request.calls == 1
        sleep.assert_not_called()

    def test_the_retry_line_has_only_the_status_and_the_attempt(self, caplog, monkeypatch):
        from src.sheets import client as client_module

        monkeypatch.setattr(client_module.logger, "propagate", True)
        request = _Request([_http_error(429), {"ok": True}])

        with caplog.at_level("WARNING", logger="receipt_ocr"):
            _execute(request, idempotent=True, sleep=MagicMock(), jitter=lambda: 0.0)

        lines = [r for r in caplog.records if getattr(r, "step", None) == "sheets_retry"]
        assert len(lines) == 1
        assert lines[0].getMessage() == "Sheets で回数制限: status=429 1回目に送り直します"
        assert "!" not in lines[0].getMessage()
        assert "dummy" not in lines[0].getMessage()


def _client_with_append(outcomes) -> tuple[CashbookClient, _Request]:
    cb = CashbookClient.__new__(CashbookClient)
    cb._config = SheetsConfig()
    cb._spreadsheet_id = "dummy"
    cb._sheet_id_cache = {}
    cb._account_code_cache = {}
    cb._sleep = MagicMock()
    request = _Request(outcomes)
    sheets = MagicMock()
    sheets.values.return_value.append.return_value = request
    cb._sheets = sheets
    return cb, request


def _record() -> ProcessRecord:
    return ProcessRecord(
        file_id="f1",
        file_name="a.jpg",
        receipt_index=0,
        processed_at="2031-01-02T10:00:00+09:00",
        status=ProcessStatus.RESERVED.value,
        cashbook_row=5,
        reservation_id="rid-1",
        details=ReceiptDetails(date="2031-01-02", amount=1200, vendor="見本商店"),
    )


def _ai_log() -> AiLogRecord:
    return AiLogRecord(timestamp="2031-01-02T10:00:00+09:00", file_id="f1")


class TestAppendIsNeverResentAfter5xx:
    """P13: 追記は 5xx で送り直さない。429 のときだけ送り直す。"""

    def test_process_log_append_is_not_resent_after_503(self):
        cb, request = _client_with_append([_http_error(503)])

        with pytest.raises(HttpError):
            cb.append_process_record(_record())

        assert request.calls == 1

    def test_process_log_append_is_resent_after_429(self):
        cb, request = _client_with_append([_http_error(429), {}])

        cb.append_process_record(_record())

        assert request.calls == 2

    def test_ai_log_append_is_not_resent_after_503(self):
        cb, request = _client_with_append([_http_error(503)])

        with pytest.raises(HttpError):
            cb.append_ai_log(_ai_log())

        assert request.calls == 1

    def test_ai_log_append_is_resent_after_429(self):
        cb, request = _client_with_append([_http_error(429), {}])

        cb.append_ai_log(_ai_log())

        assert request.calls == 2
