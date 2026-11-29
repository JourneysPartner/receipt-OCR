"""両読みの「読み」だけを行う（仕様 docs/spec_speed_phase1.md §5.1）。

呼んでよいのは `drive.download_file`・`ocr.extract_text`・`ai.extract_from_file`・
`ai.extract_receipt_data`・`second_ai.extract_from_file` だけ（P3）。Sheets・Drive の
書き込み・判定・行の予約・manual_entry には触れない。読みの結果は `FileReading` に
詰めて主スレッドへ渡し、書き込みと判断は `ProcessingManager._book_file_dual` が行う。
"""

import logging
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field

from src.ai.base import AiExtractor
from src.drive.client import DriveClient
from src.logging.logger import setup_logger
from src.models import DriveFile, OcrResult, ReceiptItem
from src.ocr.base import OcrEngine
from src.processing.reconcile import ItemDecision, needs_second_reader, reconcile

logger = setup_logger()


@dataclass
class ReadResources:
    """1 本のスレッドが使う外部の口。スレッドをまたいで共有しない（P5）。"""

    drive: DriveClient
    ocr: OcrEngine
    ai: AiExtractor
    second_ai: AiExtractor | None = None


@dataclass
class FileReading:
    """1 ファイルの読みの結果（書き込み・判断はまだしていない）。"""

    file: DriveFile
    download_error: str | None = None  # None でなければ DL 失敗（下の欄は既定のまま）
    ocr: OcrResult | None = None
    ocr_ok: bool = False
    ocr_text: str = ""  # ocr_ok でなければ ""
    image_items: list[ReceiptItem] = field(default_factory=list)
    image_error: str | None = None
    text_items: list[ReceiptItem] = field(default_factory=list)
    text_error: str | None = None
    d0: list[ItemDecision] | None = None  # image_items があるときだけ reconcile の結果
    second_called: bool = False
    second_items: list[ReceiptItem] = field(default_factory=list)
    second_error: str | None = None
    rate_retries: int = 0  # 429・503 で送り直した回数の合計
    timings_ms: dict[str, int] = field(default_factory=dict)
    # timings_ms の鍵: "download" "ocr" "image" "text" "second" "total"


def _elapsed_ms(started: float) -> int:
    """`time.monotonic()` からの経過を、負にならないミリ秒にする。"""
    return max(0, int((time.monotonic() - started) * 1000))


def _stage_logger() -> logging.Logger:
    """読みの段のログの宛先（今までと同じ `receipt_ocr` の logger）。

    読みの段は今まで `ProcessingManager` の中にあったので、ログは manager の
    `logger` に出ていた（テストもそれを差し替えて確かめている）。宛先を変えないため、
    呼ぶときに `src.processing.manager` の `logger` を見る。無ければこのモジュールの
    `logger` を使う（どちらも同じ `receipt_ocr` の logger）。文・段・`extra` は
    今までと変えない（P14）。
    """
    manager = sys.modules.get("src.processing.manager")
    sink = getattr(manager, "logger", None) if manager is not None else None
    return sink if sink is not None else logger


def read_file_dual(
    file: DriveFile,
    resources: ReadResources,
    *,
    has_marks: bool,
    sleep: Callable[[float], None] = time.sleep,
) -> FileReading:
    """両読みの「読み」だけを行う。Sheets には触れない（P3）。

    `sleep` は §6 の送り直し（第 2 歩）で使う。この歩では受け取るだけで使わない。
    """
    started = time.monotonic()
    reading = FileReading(file=file)
    timings = reading.timings_ms
    try:
        # 1. ダウンロード
        download_started = time.monotonic()
        try:
            reading.file = resources.drive.download_file(file)
        except Exception as e:
            reading.download_error = str(e)
            return reading
        finally:
            timings["download"] = _elapsed_ms(download_started)

        # 2. OCR（失敗か空でも止めず、文字は空として進む）
        ocr_started = time.monotonic()
        try:
            ocr = resources.ocr.extract_text(reading.file)
            reading.ocr = ocr
            reading.ocr_ok = not ocr.error and bool(ocr.raw_text.strip())
            reading.ocr_text = ocr.raw_text if reading.ocr_ok else ""
        finally:
            timings["ocr"] = _elapsed_ms(ocr_started)

        # 3. 画像から（1 回だけ。先に呼ぶ）
        image_started = time.monotonic()
        try:
            reading.image_items = resources.ai.extract_from_file(reading.file)
            reading.image_error = resources.ai.last_extraction_error
        except Exception as e:
            _stage_logger().error(
                f"両読み 画像からの抽出例外: {reading.file.file_name}: {e}",
                extra={"step": "dual_image_error", "file_id": reading.file.file_id},
            )
            reading.image_items = []
            reading.image_error = "api_error"
        finally:
            timings["image"] = _elapsed_ms(image_started)

        # 4. 文字から（OCR が失敗か空なら呼ばない。1 回だけ）
        if reading.ocr_ok:
            text_started = time.monotonic()
            try:
                reading.text_items = resources.ai.extract_receipt_data(
                    reading.ocr, reading.file.file_name
                )
                reading.text_error = resources.ai.last_extraction_error
            except Exception as e:
                _stage_logger().error(
                    f"両読み 文字からの抽出例外: {reading.file.file_name}: {e}",
                    extra={"step": "dual_text_error", "file_id": reading.file.file_id},
                )
                reading.text_items = []
                reading.text_error = "api_error"
            finally:
                timings["text"] = _elapsed_ms(text_started)
        else:
            reading.text_items = []
            reading.text_error = "ocr_failed"

        # 5. 画像からの明細があるときだけ、文字からと照らす
        if reading.image_items:
            reading.d0 = reconcile(reading.image_items, reading.text_items, reading.ocr_text)
        else:
            reading.d0 = None

        # 6. もう 1 人（形 B）。5 つの条件を満たすファイルだけ、1 回だけ呼ぶ。
        if (
            resources.second_ai is not None
            and reading.d0 is not None
            and reading.ocr_ok
            and not has_marks
            and needs_second_reader(reading.image_items, reading.d0)
        ):
            reading.second_called = True
            second_started = time.monotonic()
            try:
                reading.second_items = list(
                    resources.second_ai.extract_from_file(reading.file) or []
                )
                reading.second_error = resources.second_ai.last_extraction_error
            except Exception as e:
                # 例外の文には鍵などが混ざりうるので、型の名前だけを出す（N10）。
                _stage_logger().error(
                    f"両読み もう1人の抽出例外: {reading.file.file_name}: {type(e).__name__}",
                    extra={"step": "second_reader_error", "file_id": reading.file.file_id},
                )
                reading.second_items = []
                reading.second_error = "api_error"
            finally:
                timings["second"] = _elapsed_ms(second_started)
        return reading
    finally:
        # 7. 読み終えたファイルの content を空に戻す（P15）。DL 失敗のときも行う。
        reading.file.content = b""
        # 8. 全体の所要
        timings["total"] = _elapsed_ms(started)
