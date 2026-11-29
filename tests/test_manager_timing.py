"""T21: 所要のログ（仕様 §8・P14）。

`file_timing` は 1 ファイル 1 行（dry_run・DL 失敗・どちらも空でも）、
`customer_timing` はファイルのあった顧客ごとに 1 行。文にはファイル名と数字だけ。
"""

import logging
import re
from types import SimpleNamespace

import pytest

import src.processing.manager as manager_module
from src.models import OcrResult
from src.processing.reading import FileReading
from src.processing.reconcile import reconcile
from tests.test_manager_parallel import (
    OCR_TEXT,
    RecordingCashbook,
    Scenario,
    Script,
    _file,
    _item,
    _run_customer,
)

FILE_TIMING_RE = re.compile(
    r"^所要: (?P<name>\S+) "
    r"DL=(?P<dl>\d+|-)ms "
    r"OCR=(?P<ocr>\d+|-)ms "
    r"画像=(?P<image>\d+|-)ms "
    r"文字=(?P<text>\d+|-)ms "
    r"もう1人=(?P<second>\d+|-)ms "
    r"読み計=(?P<total>\d+|-)ms "
    r"待ち=(?P<wait>\d+)ms "
    r"書き=(?P<write>\d+)ms "
    r"送り直し=(?P<retries>\d+)$"
)
CUSTOMER_TIMING_RE = re.compile(
    r"^所要（顧客）: ファイル=(?P<files>\d+) "
    r"全体=(?P<all>\d+\.\d)秒 "
    r"読み合計=(?P<read>\d+\.\d)秒 "
    r"書き合計=(?P<write>\d+\.\d)秒 "
    r"並行=(?P<workers>\d+) "
    r"まとめ=(?P<group>\d+)$"
)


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


class TestFileTiming:
    def test_one_line_per_file_even_in_dry_run_dl_failure_and_both_empty(self, monkeypatch):
        files = [
            _file("t21-auto", "auto.jpg"),
            _file("t21-dl", "dlfail.jpg"),
            _file("t21-empty", "empty.jpg"),
        ]
        auto = _item("2031-02-01", 1200)
        scripts = {
            "t21-auto": Script(image_items=[auto], text_items=[auto]),
            "t21-dl": Script(download_error=RuntimeError("見本のDL失敗")),
            "t21-empty": Script(),
        }

        with _CaptureLogs() as records:
            _run_customer(
                monkeypatch,
                Scenario(files, scripts),
                workers=1,
                dry_run=True,
                validate=True,
                cb=RecordingCashbook(),
            )

        lines = _messages(records, "file_timing")
        assert len(lines) == 3
        assert {FILE_TIMING_RE.match(line).group("name") for line in lines} == {
            "auto.jpg",
            "dlfail.jpg",
            "empty.jpg",
        }
        for line in lines:
            match = FILE_TIMING_RE.match(line)
            assert match, line
            assert match.group("wait") == "0"
            assert match.group("retries") == "0"
            assert OCR_TEXT not in line
            assert "t21-" not in line

        dl_line = next(line for line in lines if "dlfail.jpg" in line)
        assert "OCR=-ms" in dl_line
        assert "画像=-ms" in dl_line
        assert "文字=-ms" in dl_line

    @pytest.mark.parametrize("workers", [4, 8])
    def test_the_parallel_path_logs_one_line_per_file(self, monkeypatch, workers):
        files = [_file(f"t21p-{index}", f"p-{index}.jpg") for index in range(4)]
        scripts = {
            file.file_id: Script(
                image_items=[_item(f"2031-03-{index + 1:02d}", 500)],
                text_items=[_item(f"2031-03-{index + 1:02d}", 500)],
            )
            for index, file in enumerate(files)
        }

        with _CaptureLogs() as records:
            _run_customer(monkeypatch, Scenario(files, scripts), workers=workers)

        lines = _messages(records, "file_timing")
        assert len(lines) == 4
        assert {FILE_TIMING_RE.match(line).group("name") for line in lines} == {
            f"p-{index}.jpg" for index in range(4)
        }
        customer = _messages(records, "customer_timing")
        assert len(customer) == 1
        assert CUSTOMER_TIMING_RE.match(customer[0]).group("workers") == str(workers)


class TestCustomerTiming:
    def test_reads_and_writes_are_the_sums_for_the_customer(self, monkeypatch):
        files = [_file("t21-sum-1", "sum-1.jpg"), _file("t21-sum-2", "sum-2.jpg")]
        scripts = {
            "t21-sum-1": Script(image_items=[_item("2031-04-01", 100)]),
            "t21-sum-2": Script(image_items=[_item("2031-04-02", 200)]),
        }
        readings = {}
        for file in files:
            items = [_item("2031-04-01", 100)]
            ocr = OcrResult(raw_text=OCR_TEXT, engine="fake-vision", confidence=0.9)
            readings[file.file_id] = FileReading(
                file=file,
                ocr=ocr,
                ocr_ok=True,
                ocr_text=OCR_TEXT,
                image_items=items,
                text_items=items,
                d0=reconcile(items, items, OCR_TEXT),
                timings_ms={"download": 10, "ocr": 20, "image": 30, "text": 40, "total": 0},
            )
        readings["t21-sum-1"].timings_ms["total"] = 120
        readings["t21-sum-2"].timings_ms["total"] = 80

        def fake_read(file, _resources, *, has_marks, sleep=None):
            return readings[file.file_id]

        times = iter([0.0, 10.0, 10.5, 11.0, 12.2, 12.2])
        monkeypatch.setattr(manager_module, "read_file_dual", fake_read)
        monkeypatch.setattr(manager_module, "time", SimpleNamespace(monotonic=lambda: next(times)))

        with _CaptureLogs() as records:
            _run_customer(
                monkeypatch,
                Scenario(files, scripts),
                workers=1,
                dry_run=True,
                validate=True,
                cb=RecordingCashbook(),
            )

        lines = _messages(records, "customer_timing")
        assert len(lines) == 1
        match = CUSTOMER_TIMING_RE.match(lines[0])
        assert match, lines[0]
        assert match.group("files") == "2"
        assert match.group("all") == "12.2"
        assert match.group("read") == "0.2"
        assert match.group("write") == "1.7"
        assert match.group("workers") == "1"
        assert OCR_TEXT not in lines[0]

    def test_no_customer_timing_without_files(self, monkeypatch):
        with _CaptureLogs() as records:
            _run_customer(monkeypatch, Scenario([]), workers=1, dry_run=True, validate=True)

        assert _messages(records, "customer_timing") == []
        assert _messages(records, "file_timing") == []
