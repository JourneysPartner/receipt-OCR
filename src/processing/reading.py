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

# 回数制限（429）と混雑（503）だけ、待って送り直す（§6）。
RATE_RETRY_CODES = (429, 503)
RATE_RETRY_WAITS = (5.0, 15.0, 30.0)  # 秒。最大 3 回送り直す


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


def _rate_retry_notice(file: DriveFile, label: str) -> Callable[[int, int], None]:
    """§6 の送り直しの 1 行（文にはファイル名と数字だけ。P14）。"""

    def notice(code: int, attempt: int) -> None:
        _stage_logger().warning(
            f"回数制限で送り直します: {file.file_name} {label} code={code} {attempt}回目",
            extra={"step": "ai_rate_retry"},
        )

    return notice


def _reset_last_call_info(extractor) -> None:
    """前の呼び出しの `last_call_info`（辞書）を消す（L1）。

    同じ実体で前の読みが残した 429・503 を、次の呼び出しの結果と取り違えないため、
    呼ぶ前に消す。辞書でない値（`MagicMock` など）と、属性を持たない実体は触らない。
    """
    if hasattr(extractor, "last_call_info") and isinstance(extractor.last_call_info, dict):
        extractor.last_call_info = None


def _last_error_code(extractor) -> int | None:
    """直前の呼び出しのエラーコード（分からなければ None）。

    `MagicMock` など `last_call_info` が辞書でないものは None（送り直さない）。
    """
    info = getattr(extractor, "last_call_info", None)
    if not isinstance(info, dict):
        return None
    code = info.get("error_code")
    return code if isinstance(code, int) and not isinstance(code, bool) else None


def _extract_with_rate_retry(
    call: Callable[[], list[ReceiptItem] | None],
    extractor,
    sleep: Callable[[float], None],
    on_exception: Callable[[Exception], None],
    on_retry: Callable[[int, int], None] | None = None,
) -> tuple[list[ReceiptItem], str | None, int]:
    """1 回の読みを呼び、429・503 の `api_error` だけ待って送り直す（§6）。

    戻り値: (明細, 失敗の種類, 送り直した回数)。`on_exception` は失敗のたびに 1 回、
    `on_retry` は送り直すたびに (エラーコード, 何回目か) で 1 回呼ぶ。
    """
    retries = 0
    while True:
        _reset_last_call_info(extractor)
        try:
            items = list(call() or [])
            error = extractor.last_extraction_error
        except Exception as e:
            on_exception(e)  # 今と同じログを出す
            items, error = [], "api_error"
        if error != "api_error" or retries >= len(RATE_RETRY_WAITS):
            return items, error, retries
        code = _last_error_code(extractor)
        if code not in RATE_RETRY_CODES:
            return items, error, retries
        if on_retry is not None:
            on_retry(code, retries + 1)
        sleep(RATE_RETRY_WAITS[retries])
        retries += 1


def read_file_dual(
    file: DriveFile,
    resources: ReadResources,
    *,
    has_marks: bool,
    sleep: Callable[[float], None] = time.sleep,
) -> FileReading:
    """両読みの「読み」だけを行う。Sheets には触れない（P3）。

    `sleep` は §6 の送り直し（429・503 の待ち）に使う。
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

        # 3. 画像から（1 回だけ。先に呼ぶ。429・503 は §6 で送り直す）
        image_started = time.monotonic()

        def log_image_exception(e: Exception) -> None:
            _stage_logger().error(
                f"両読み 画像からの抽出例外: {reading.file.file_name}: {e}",
                extra={"step": "dual_image_error", "file_id": reading.file.file_id},
            )

        try:
            reading.image_items, reading.image_error, retries = _extract_with_rate_retry(
                lambda: resources.ai.extract_from_file(reading.file),
                resources.ai,
                sleep,
                log_image_exception,
                on_retry=_rate_retry_notice(reading.file, "画像から"),
            )
            reading.rate_retries += retries
        finally:
            timings["image"] = _elapsed_ms(image_started)

        # 4. 文字から（OCR が失敗か空なら呼ばない。1 回だけ。429・503 は §6）
        if reading.ocr_ok:
            text_started = time.monotonic()

            def log_text_exception(e: Exception) -> None:
                _stage_logger().error(
                    f"両読み 文字からの抽出例外: {reading.file.file_name}: {e}",
                    extra={"step": "dual_text_error", "file_id": reading.file.file_id},
                )

            try:
                reading.text_items, reading.text_error, retries = _extract_with_rate_retry(
                    lambda: resources.ai.extract_receipt_data(reading.ocr, reading.file.file_name),
                    resources.ai,
                    sleep,
                    log_text_exception,
                    on_retry=_rate_retry_notice(reading.file, "文字から"),
                )
                reading.rate_retries += retries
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

            def log_second_exception(e: Exception) -> None:
                # 例外の文には鍵などが混ざりうるので、型の名前だけを出す（N10）。
                _stage_logger().error(
                    f"両読み もう1人の抽出例外: {reading.file.file_name}: {type(e).__name__}",
                    extra={"step": "second_reader_error", "file_id": reading.file.file_id},
                )

            try:
                reading.second_items, reading.second_error, retries = _extract_with_rate_retry(
                    lambda: resources.second_ai.extract_from_file(reading.file),
                    resources.second_ai,
                    sleep,
                    log_second_exception,
                    on_retry=_rate_retry_notice(reading.file, "もう1人"),
                )
                reading.rate_retries += retries
            finally:
                timings["second"] = _elapsed_ms(second_started)
        return reading
    finally:
        # 7. 読み終えたファイルの content を空に戻す（P15）。DL 失敗のときも行う。
        reading.file.content = b""
        # 8. 全体の所要
        timings["total"] = _elapsed_ms(started)
