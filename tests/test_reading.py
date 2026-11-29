"""`read_file_dual`（仕様 docs/spec_speed_phase1.md §5.1）のテスト。

Drive・Vision・Gemini はすべて偽物。日付・金額・店名は架空のもの。ネットワークは使わない。
書き込みの口（`rename_file_as_done`・`rename_file_as_duplicate`・`append_description_lines`）は、
呼ばれたら失敗する偽物にして、読みの段から呼ばれないことを見る（P3・T2）。
"""

from dataclasses import dataclass, field
from unittest.mock import MagicMock

import pytest

import src.processing.manager as manager_module
from src.config import (
    AiConfig,
    AppConfig,
    DriveConfig,
    MasterConfig,
    OcrConfig,
    SheetsConfig,
    TemplateConfig,
)
from src.models import DriveFile, OcrResult, ReceiptItem
from src.processing.manager import ProcessingManager
from src.processing.reading import FileReading, ReadResources, read_file_dual

TODAY = "2031-01-02"
OCR_TEXT = "見本 合計 1000"
FAKE_ERROR_TEXT = "fake-error-detail-0000"


def _file() -> DriveFile:
    return DriveFile(
        file_id="sample-file-1",
        file_name="sample-1.jpg",
        mime_type="image/jpeg",
        folder_id="sample-folder-1",
    )


def _item(day: str = TODAY, amount: int = 1000) -> ReceiptItem:
    return ReceiptItem(
        date=day,
        amount=amount,
        vendor="見本商店",
        description="見本の摘要",
        account="雑費",
        tax_category="課税仕入10%",
        confidence=0.9,
    )


def _ocr(raw_text: str = OCR_TEXT, error: str | None = None) -> OcrResult:
    return OcrResult(raw_text=raw_text, engine="fake-vision", confidence=0.9, error=error)


class Recorder:
    """すべての偽物で 1 本の記録を共有する（T1 の順と回数）。"""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.forbidden_writes: list[str] = []

    def add(self, name: str) -> None:
        self.calls.append(name)

    def add_forbidden_write(self, name: str) -> None:
        self.forbidden_writes.append(name)


class FakeDrive:
    """ダウンロードだけを口にし、書き込みの口は呼ばれたら失敗する。"""

    def __init__(self, recorder: Recorder, *, download_error: Exception | None = None) -> None:
        self.recorder = recorder
        self.download_error = download_error
        self.downloaded: DriveFile | None = None
        self.rename_file_as_done = self._forbidden_write("rename_file_as_done")
        self.rename_file_as_duplicate = self._forbidden_write("rename_file_as_duplicate")
        self.append_description_lines = self._forbidden_write("append_description_lines")

    def _forbidden_write(self, name: str):
        """記録してから失敗する（`except Exception` に握られても記録が残る。L5）。"""

        def fail(*_args, **_kwargs):
            self.recorder.add_forbidden_write(name)
            raise AssertionError("読みの段で書き込みの口を呼んだ（P3）")

        return fail

    def download_file(self, file: DriveFile) -> DriveFile:
        self.recorder.add("download")
        if self.download_error is not None:
            raise self.download_error
        # 本物と同じく、中身を持つ別の実体を返す（P15 でその中身を空に戻す）
        self.downloaded = DriveFile(
            file_id=file.file_id,
            file_name=file.file_name,
            mime_type=file.mime_type,
            folder_id=file.folder_id,
            content=b"fake-receipt-bytes",
        )
        return self.downloaded


class FakeOcr:
    def __init__(self, recorder: Recorder, result: OcrResult) -> None:
        self.recorder = recorder
        self.result = result

    def extract_text(self, file: DriveFile) -> OcrResult:
        self.recorder.add("ocr")
        return self.result


class FakeReaders:
    """主の読み手。画像からと文字からの失敗の種類を、実体ごとに持つ。"""

    def __init__(
        self,
        recorder: Recorder,
        *,
        image_items=None,
        image_error: str | None = None,
        image_exception: Exception | None = None,
        text_items=None,
        text_error: str | None = None,
        text_exception: Exception | None = None,
    ) -> None:
        self.recorder = recorder
        self.image_items = list(image_items or [])
        self.image_error = image_error
        self.image_exception = image_exception
        self.text_items = list(text_items or [])
        self.text_error = text_error
        self.text_exception = text_exception
        self.last_extraction_error: str | None = None
        self.text_file_name: str | None = None

    def extract_from_file(self, file: DriveFile) -> list[ReceiptItem]:
        self.recorder.add("image")
        if self.image_exception is not None:
            raise self.image_exception
        self.last_extraction_error = self.image_error
        return self.image_items

    def extract_receipt_data(self, ocr: OcrResult, file_name: str) -> list[ReceiptItem]:
        self.recorder.add("text")
        self.text_file_name = file_name
        if self.text_exception is not None:
            raise self.text_exception
        self.last_extraction_error = self.text_error
        return self.text_items


class FakeSecondReader:
    def __init__(
        self,
        recorder: Recorder,
        *,
        items=None,
        error: str | None = None,
        exception: Exception | None = None,
    ) -> None:
        self.recorder = recorder
        self.items = list(items or [])
        self.error = error
        self.exception = exception
        self.last_extraction_error: str | None = None

    def extract_from_file(self, file: DriveFile) -> list[ReceiptItem]:
        self.recorder.add("second")
        if self.exception is not None:
            raise self.exception
        self.last_extraction_error = self.error
        return self.items


@dataclass
class Attempt:
    """送り直しのテスト用に、1 回の呼び出しの結果を決める。"""

    items: list = field(default_factory=list)
    error: str | None = None
    error_code: int | None = None
    exception: Exception | None = None
    call_info_is_a_dict: bool = True


class ScriptedReader:
    """画像からと文字からで別々の結果の列を返す読み手（T14）。"""

    def __init__(self, *, image=(), text=()) -> None:
        self._image = list(image)
        self._text = list(text)
        self.image_calls = 0
        self.text_calls = 0
        self.last_extraction_error: str | None = None
        self.last_call_info: object = None

    def _run(self, attempts: list[Attempt], calls: int) -> list:
        attempt = attempts[min(calls, len(attempts) - 1)] if attempts else Attempt()
        self.last_call_info = (
            {"error_code": attempt.error_code} if attempt.call_info_is_a_dict else MagicMock()
        )
        if attempt.exception is not None:
            raise attempt.exception
        self.last_extraction_error = attempt.error
        return list(attempt.items)

    def extract_from_file(self, file: DriveFile) -> list:
        calls = self.image_calls
        self.image_calls += 1
        return self._run(self._image, calls)

    def extract_receipt_data(self, ocr: OcrResult, file_name: str) -> list:
        calls = self.text_calls
        self.text_calls += 1
        return self._run(self._text, calls)


@dataclass
class Scene:
    recorder: Recorder
    drive: FakeDrive
    ocr: FakeOcr
    readers: FakeReaders
    second: FakeSecondReader | None

    def resources(self) -> ReadResources:
        return ReadResources(
            drive=self.drive,
            ocr=self.ocr,
            ai=self.readers,
            second_ai=self.second,
        )

    def read(self, file: DriveFile | None = None, *, has_marks: bool = False) -> FileReading:
        return read_file_dual(
            file if file is not None else _file(),
            self.resources(),
            has_marks=has_marks,
        )


def _scene(
    *,
    download_error: Exception | None = None,
    ocr_result: OcrResult | None = None,
    image_items=None,
    image_error: str | None = None,
    image_exception: Exception | None = None,
    text_items=None,
    text_error: str | None = None,
    text_exception: Exception | None = None,
    second_items=None,
    second_error: str | None = None,
    second_exception: Exception | None = None,
    with_second: bool = True,
) -> Scene:
    recorder = Recorder()
    return Scene(
        recorder=recorder,
        drive=FakeDrive(recorder, download_error=download_error),
        ocr=FakeOcr(recorder, ocr_result if ocr_result is not None else _ocr()),
        readers=FakeReaders(
            recorder,
            image_items=image_items,
            image_error=image_error,
            image_exception=image_exception,
            text_items=text_items,
            text_error=text_error,
            text_exception=text_exception,
        ),
        second=(
            FakeSecondReader(
                recorder,
                items=second_items,
                error=second_error,
                exception=second_exception,
            )
            if with_second
            else None
        ),
    )


MISMATCH = {"image_items": [_item(TODAY, 1000)], "text_items": [_item(TODAY, 1500)]}


class TestCallOrder:
    """T1: DL → OCR → 画像 → 文字 →（条件が揃えば）もう 1 人。それぞれ 1 回。"""

    def test_download_ocr_image_text_second_each_once(self):
        scene = _scene(**MISMATCH, second_items=[_item(TODAY, 1500)])

        reading = scene.read()

        assert scene.recorder.calls == ["download", "ocr", "image", "text", "second"]
        assert reading.second_called is True

    def test_every_item_matched_skips_the_second_reader(self):
        scene = _scene(image_items=[_item()], text_items=[_item()], second_items=[_item()])

        reading = scene.read()

        assert scene.recorder.calls == ["download", "ocr", "image", "text"]
        assert reading.second_called is False


class TestNoWrites:
    """T2・P3: どの分岐でも書き込みの口を呼ばない。"""

    BRANCHES = [
        # すべて合う
        {"image_items": [_item()], "text_items": [_item()]},
        # DL 失敗
        {"download_error": RuntimeError("サンプル失敗")},
        # OCR 失敗
        {"ocr_result": _ocr("", error="ocr error"), "image_items": [_item()]},
        # OCR の文字が空
        {"ocr_result": _ocr("   "), "image_items": [_item()]},
        # 画像からが空
        {"image_items": [], "text_items": [_item()]},
        # どちらも空
        {"image_items": [], "text_items": []},
        # 画像からの例外
        {"image_exception": RuntimeError("サンプル画像")},
        # 文字からの例外
        {**MISMATCH, "text_exception": RuntimeError("サンプル文字")},
        # もう 1 人の例外
        {**MISMATCH, "second_exception": RuntimeError("サンプルもう1人")},
    ]

    @pytest.mark.parametrize("options", BRANCHES)
    def test_no_branch_calls_a_write_method(self, options):
        scene = _scene(**options)

        reading = scene.read()

        assert isinstance(reading, FileReading)
        # 握りつぶされても残る記録（L5）。1 回でも呼ばれたら失敗する。
        assert scene.recorder.forbidden_writes == []


class TestFields:
    """T3: `FileReading` の欄が、今の流れで使う値と同じになる。"""

    def test_both_readings_present(self):
        image = [_item(TODAY, 1000)]
        text = [_item(TODAY, 1000)]
        scene = _scene(image_items=image, text_items=text)

        reading = scene.read()

        assert reading.download_error is None
        assert reading.ocr is scene.ocr.result
        assert reading.ocr_ok is True
        assert reading.ocr_text == OCR_TEXT
        assert reading.image_items == image
        assert reading.image_error is None
        assert reading.text_items == text
        assert reading.text_error is None
        assert reading.d0 is not None
        assert [decision.matched for decision in reading.d0] == [True]
        assert reading.second_called is False
        assert reading.second_items == []
        assert reading.second_error is None
        assert reading.rate_retries == 0
        assert reading.file is scene.drive.downloaded

    def test_download_failure_stops_before_ocr(self):
        scene = _scene(download_error=RuntimeError("サンプル失敗"))

        reading = scene.read()

        assert reading.download_error == "サンプル失敗"
        assert reading.ocr is None
        assert reading.ocr_ok is False
        assert reading.ocr_text == ""
        assert reading.image_items == []
        assert reading.image_error is None
        assert reading.text_items == []
        assert reading.text_error is None
        assert reading.d0 is None
        assert reading.second_called is False
        assert scene.recorder.calls == ["download"]
        assert reading.file.file_id == "sample-file-1"

    def test_ocr_failure_continues_without_text(self):
        scene = _scene(
            ocr_result=_ocr("", error="ocr error"),
            image_items=[_item(TODAY, 1000)],
            text_items=[_item(TODAY, 1000)],
        )

        reading = scene.read()

        assert reading.ocr_ok is False
        assert reading.ocr_text == ""
        assert reading.image_items == [_item(TODAY, 1000)]
        assert reading.image_error is None
        assert reading.text_items == []
        assert reading.text_error == "ocr_failed"
        assert reading.d0 is not None
        assert reading.second_called is False
        assert scene.recorder.calls == ["download", "ocr", "image"]

    def test_empty_ocr_text_is_treated_as_a_failure(self):
        scene = _scene(ocr_result=_ocr("   "), image_items=[_item()])

        reading = scene.read()

        assert reading.ocr_ok is False
        assert reading.ocr_text == ""
        assert reading.text_items == []
        assert reading.text_error == "ocr_failed"
        assert "text" not in scene.recorder.calls

    def test_empty_image_keeps_the_text_reading(self):
        scene = _scene(image_items=[], text_items=[_item()])

        reading = scene.read()

        assert reading.image_items == []
        assert reading.image_error is None
        assert reading.text_items == [_item()]
        assert reading.text_error is None
        assert reading.d0 is None
        assert reading.second_called is False
        assert scene.recorder.calls == ["download", "ocr", "image", "text"]

    def test_empty_text_keeps_the_image_reading(self):
        scene = _scene(image_items=[_item()], text_items=[], with_second=False)

        reading = scene.read()

        assert reading.image_items == [_item()]
        assert reading.image_error is None
        assert reading.text_items == []
        assert reading.text_error is None
        assert reading.d0 is not None
        assert reading.second_called is False

    def test_both_empty(self):
        scene = _scene(image_items=[], text_items=[])

        reading = scene.read()

        assert reading.image_items == []
        assert reading.text_items == []
        assert reading.d0 is None
        assert reading.second_called is False
        assert "second" not in scene.recorder.calls

    def test_image_reader_exception_becomes_api_error(self):
        scene = _scene(**MISMATCH, image_exception=RuntimeError("サンプル画像"))

        reading = scene.read()

        assert reading.image_items == []
        assert reading.image_error == "api_error"
        assert reading.text_items == [_item(TODAY, 1500)]
        assert reading.text_error is None
        assert reading.d0 is None

    def test_text_reader_exception_becomes_api_error(self):
        scene = _scene(**MISMATCH, text_exception=RuntimeError("サンプル文字"))

        reading = scene.read()

        assert reading.image_items == [_item(TODAY, 1000)]
        assert reading.image_error is None
        assert reading.text_items == []
        assert reading.text_error == "api_error"
        assert reading.d0 is not None

    def test_second_reader_exception_becomes_api_error(self):
        scene = _scene(**MISMATCH, second_exception=RuntimeError("サンプルもう1人"))

        reading = scene.read()

        assert reading.second_called is True
        assert reading.second_items == []
        assert reading.second_error == "api_error"
        assert reading.image_items == [_item(TODAY, 1000)]
        assert reading.text_items == [_item(TODAY, 1500)]
        assert reading.d0 is not None


class TestStageLogs:
    """例外のログの文・段・`extra` は今までと同じ（P14）。"""

    def test_image_and_text_exception_logs_are_unchanged(self, monkeypatch):
        fake_logger = MagicMock()
        monkeypatch.setattr(manager_module, "logger", fake_logger)
        scene = _scene(
            image_exception=RuntimeError("サンプル画像"),
            text_exception=RuntimeError("サンプル文字"),
        )

        scene.read()

        errors = {
            call.kwargs["extra"]["step"]: call.args[0] for call in fake_logger.error.call_args_list
        }
        assert errors["dual_image_error"] == (
            "両読み 画像からの抽出例外: sample-1.jpg: サンプル画像"
        )
        assert errors["dual_text_error"] == (
            "両読み 文字からの抽出例外: sample-1.jpg: サンプル文字"
        )

    def test_second_reader_exception_log_has_only_the_type_name(self, monkeypatch):
        fake_logger = MagicMock()
        monkeypatch.setattr(manager_module, "logger", fake_logger)
        scene = _scene(
            **MISMATCH,
            second_exception=RuntimeError(f"failed with {FAKE_ERROR_TEXT}"),
        )

        scene.read()

        errors = [
            call
            for call in fake_logger.error.call_args_list
            if call.kwargs.get("extra", {}).get("step") == "second_reader_error"
        ]
        assert len(errors) == 1
        assert errors[0].args[0] == "両読み もう1人の抽出例外: sample-1.jpg: RuntimeError"
        assert errors[0].kwargs["extra"]["file_id"] == "sample-file-1"
        assert FAKE_ERROR_TEXT not in str(fake_logger.error.call_args_list)


class TestContentIsCleared:
    """P15: どの分岐でも、読み終えたファイルの content は空（`b""`）。"""

    BRANCHES = TestNoWrites.BRANCHES

    @pytest.mark.parametrize("options", BRANCHES)
    def test_content_is_empty_in_every_branch(self, options):
        scene = _scene(**options)

        reading = scene.read()

        assert reading.file.content == b""

    def test_the_downloaded_object_is_the_one_cleared(self):
        scene = _scene(image_items=[_item()], text_items=[_item()])

        reading = scene.read()

        assert scene.drive.downloaded is not None
        assert reading.file is scene.drive.downloaded
        assert scene.drive.downloaded.content == b""


class TestSecondReaderConditions:
    """T4: もう 1 人を呼ぶ 5 つの条件を 1 つずつ外すと、呼ばない。"""

    def test_called_when_all_five_conditions_hold(self):
        scene = _scene(**MISMATCH, second_items=[_item(TODAY, 1500)])

        reading = scene.read()

        assert reading.second_called is True
        assert scene.recorder.calls.count("second") == 1

    def test_not_called_without_a_second_reader(self):
        scene = _scene(**MISMATCH, with_second=False)

        reading = scene.read()

        assert reading.second_called is False
        assert "second" not in scene.recorder.calls

    def test_not_called_when_the_image_reading_is_empty(self):
        scene = _scene(image_items=[], text_items=[_item()], second_items=[_item()])

        reading = scene.read()

        assert reading.second_called is False
        assert "second" not in scene.recorder.calls

    def test_not_called_when_ocr_is_not_ok(self):
        scene = _scene(
            ocr_result=_ocr("", error="ocr error"),
            image_items=[_item(TODAY, 1000)],
            second_items=[_item(TODAY, 1000)],
        )

        reading = scene.read()

        assert reading.second_called is False
        assert "second" not in scene.recorder.calls

    def test_not_called_when_the_file_has_numbered_marks(self):
        scene = _scene(**MISMATCH, second_items=[_item(TODAY, 1500)])

        reading = scene.read(has_marks=True)

        assert reading.second_called is False
        assert "second" not in scene.recorder.calls

    def test_not_called_when_every_item_matched(self):
        scene = _scene(image_items=[_item()], text_items=[_item()], second_items=[_item()])

        reading = scene.read()

        assert reading.second_called is False
        assert "second" not in scene.recorder.calls


class TestOwnReadResources:
    """§5.2: 読みの口は、呼んだときの `self._drive` などから作る。"""

    def test_reads_the_attributes_at_call_time(self):
        config = AppConfig(
            master=MasterConfig(spreadsheet_id="sample-master"),
            template=TemplateConfig(),
            drive=DriveConfig(),
            sheets=SheetsConfig(),
            ocr=OcrConfig(),
            ai=AiConfig(flow="dual"),
        )
        drive = MagicMock()
        ocr = MagicMock()
        ai = MagicMock()
        second = MagicMock()
        manager = ProcessingManager(
            config=config,
            drive=drive,
            master=MagicMock(),
            ocr=ocr,
            ai=ai,
            corrector=MagicMock(),
            second_ai=second,
        )

        first = manager._own_read_resources()
        other_drive = MagicMock()
        manager._drive = other_drive
        current = manager._own_read_resources()

        assert first.drive is drive
        assert current.drive is other_drive
        assert current.ocr is ocr
        assert current.ai is ai
        assert current.second_ai is second


class TestRateRetryIsNotImplementedYet:
    """§6 の送り直しはこの歩では入れない（`sleep` は受け取るだけ）。"""

    def test_sleep_is_accepted_but_never_called(self):
        scene = _scene(**MISMATCH, second_items=[_item(TODAY, 1500)])

        def sleep(_seconds: float) -> None:
            raise AssertionError("この歩では sleep を呼ばない")

        reading = read_file_dual(_file(), scene.resources(), has_marks=False, sleep=sleep)

        assert reading.second_called is True
        assert reading.rate_retries == 0


class TestRateRetry:
    """T14・§6: 429・503 の `api_error` だけ、5・15・30 秒待って送り直す。"""

    @staticmethod
    def _scene(reader: ScriptedReader, second: ScriptedReader | None = None) -> Scene:
        recorder = Recorder()
        return Scene(
            recorder=recorder,
            drive=FakeDrive(recorder),
            ocr=FakeOcr(recorder, _ocr()),
            readers=reader,
            second=second,
        )

    @staticmethod
    def _read(scene: Scene, sleeps: list[float]) -> FileReading:
        return read_file_dual(_file(), scene.resources(), has_marks=False, sleep=sleeps.append)

    def test_429_on_the_image_is_retried_and_the_second_success_is_used(self):
        image = _item(TODAY, 1000)
        reader = ScriptedReader(
            image=[Attempt(error="api_error", error_code=429), Attempt(items=[image])],
            text=[Attempt(items=[image])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.image_calls == 2
        assert reading.image_items == [image]
        assert reading.image_error is None
        assert reading.rate_retries == 1
        assert sleeps == [5.0]

    def test_503_on_the_text_is_retried(self):
        image = _item(TODAY, 1000)
        text = _item(TODAY, 1000)
        reader = ScriptedReader(
            image=[Attempt(items=[image])],
            text=[Attempt(error="api_error", error_code=503), Attempt(items=[text])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.text_calls == 2
        assert reading.text_items == [text]
        assert reading.text_error is None
        assert reading.rate_retries == 1
        assert sleeps == [5.0]

    def test_three_retries_then_the_fourth_failure_is_kept(self):
        reader = ScriptedReader(
            image=[
                Attempt(error="api_error", error_code=429),
                Attempt(error="api_error", error_code=503),
                Attempt(error="api_error", error_code=429),
                Attempt(error="api_error", error_code=503),
            ],
            text=[Attempt(items=[_item()])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.image_calls == 4
        assert reading.image_items == []
        assert reading.image_error == "api_error"
        assert reading.rate_retries == 3
        assert sleeps == [5.0, 15.0, 30.0]

    def test_a_success_after_a_retry_stops_retrying(self):
        reader = ScriptedReader(
            image=[
                Attempt(error="api_error", error_code=429),
                Attempt(items=[_item()]),
            ],
            text=[Attempt(items=[_item()])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.image_calls == 2
        assert reading.rate_retries == 1
        assert sleeps == [5.0]

    @pytest.mark.parametrize("code", [400, 500, None])
    def test_other_error_codes_are_not_retried(self, code):
        reader = ScriptedReader(
            image=[Attempt(error="api_error", error_code=code), Attempt(items=[_item()])],
            text=[Attempt(items=[_item()])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.image_calls == 1
        assert reading.rate_retries == 0
        assert sleeps == []

    def test_a_stale_call_info_does_not_cause_a_retry(self):
        scene = _scene(image_exception=RuntimeError("サンプル画像"))
        # 前の呼び出しが残した 429。次の呼び出しは API を呼ぶ前に例外を上げるので、
        # これを上書きしない（L1）。
        scene.readers.last_call_info = {"error_code": 429}
        sleeps: list[float] = []

        reading = read_file_dual(_file(), scene.resources(), has_marks=False, sleep=sleeps.append)

        assert scene.recorder.calls.count("image") == 1
        assert reading.image_error == "api_error"
        assert reading.rate_retries == 0
        assert sleeps == []

    def test_a_non_dict_last_call_info_is_not_retried(self):
        reader = ScriptedReader(
            image=[
                Attempt(error="api_error", error_code=429, call_info_is_a_dict=False),
                Attempt(items=[_item()]),
            ],
            text=[Attempt(items=[_item()])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.image_calls == 1
        assert reading.rate_retries == 0
        assert sleeps == []

    @pytest.mark.parametrize("error", ["parse_error", "zero_items"])
    def test_parse_and_zero_item_errors_are_not_retried_even_with_429(self, error):
        reader = ScriptedReader(
            image=[Attempt(error=error, error_code=429), Attempt(items=[_item()])],
            text=[Attempt(items=[_item()])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.image_calls == 1
        assert reading.image_error == error
        assert reading.rate_retries == 0
        assert sleeps == []

    def test_the_second_reader_is_retried_too(self):
        image = _item(TODAY, 1000)
        second_item = _item(TODAY, 1000)
        reader = ScriptedReader(
            image=[Attempt(items=[image])],
            text=[Attempt(items=[_item(TODAY, 1500)])],
        )
        second = ScriptedReader(
            image=[
                Attempt(error="api_error", error_code=429),
                Attempt(items=[second_item]),
            ]
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader, second), sleeps)

        assert second.image_calls == 2
        assert reading.second_called is True
        assert reading.second_items == [second_item]
        assert reading.second_error is None
        assert reading.rate_retries == 1
        assert sleeps == [5.0]

    def test_an_exception_with_429_is_retried_and_logged_once_per_attempt(self, monkeypatch):
        fake_logger = MagicMock()
        monkeypatch.setattr(manager_module, "logger", fake_logger)
        reader = ScriptedReader(
            image=[
                Attempt(error="api_error", error_code=429, exception=RuntimeError("サンプル429")),
                Attempt(items=[_item()]),
            ],
            text=[Attempt(items=[_item()])],
        )
        sleeps: list[float] = []

        reading = self._read(self._scene(reader), sleeps)

        assert reader.image_calls == 2
        assert reading.rate_retries == 1
        assert sleeps == [5.0]
        errors = [
            call
            for call in fake_logger.error.call_args_list
            if call.kwargs.get("extra", {}).get("step") == "dual_image_error"
        ]
        assert len(errors) == 1
        assert errors[0].args[0] == "両読み 画像からの抽出例外: sample-1.jpg: サンプル429"

    def test_each_retry_logs_a_warning_with_the_rate_step(self, monkeypatch):
        fake_logger = MagicMock()
        monkeypatch.setattr(manager_module, "logger", fake_logger)
        reader = ScriptedReader(
            image=[
                Attempt(error="api_error", error_code=429),
                Attempt(error="api_error", error_code=503),
                Attempt(items=[_item()]),
            ],
            text=[Attempt(items=[_item()])],
        )

        self._read(self._scene(reader), [])

        warnings = [
            call
            for call in fake_logger.warning.call_args_list
            if call.kwargs.get("extra", {}).get("step") == "ai_rate_retry"
        ]
        assert [call.args[0] for call in warnings] == [
            "回数制限で送り直します: sample-1.jpg 画像から code=429 1回目",
            "回数制限で送り直します: sample-1.jpg 画像から code=503 2回目",
        ]


class TestTimings:
    """timings_ms は、呼んだ段の鍵だけと `total`。値は 0 以上の int。"""

    def test_all_stages(self):
        scene = _scene(**MISMATCH, second_items=[_item(TODAY, 1500)])

        reading = scene.read()

        assert set(reading.timings_ms) == {
            "download",
            "ocr",
            "image",
            "text",
            "second",
            "total",
        }
        for value in reading.timings_ms.values():
            assert isinstance(value, int)
            assert not isinstance(value, bool)
            assert value >= 0

    @pytest.mark.parametrize(
        ("options", "expected"),
        [
            ({"download_error": RuntimeError("サンプル失敗")}, {"download", "total"}),
            (
                {"ocr_result": _ocr("", error="ocr error"), "image_items": [_item()]},
                {"download", "ocr", "image", "total"},
            ),
            (
                {"image_items": [], "text_items": [_item()]},
                {"download", "ocr", "image", "text", "total"},
            ),
        ],
    )
    def test_stages_that_were_not_called_have_no_key(self, options, expected):
        scene = _scene(**options)

        reading = scene.read()

        assert set(reading.timings_ms) == expected
        assert all(value >= 0 for value in reading.timings_ms.values())
