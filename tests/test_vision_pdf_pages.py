"""Vision の PDF 全ページ読み取りのテスト（仕様 §7.4）"""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from src.config import OcrConfig
from src.models import DriveFile
from src.ocr.vision import VisionDocumentOcrEngine, VisionOcrEngine


def _pdf_file(name: str = "a.pdf") -> DriveFile:
    return DriveFile(
        file_id="f1",
        file_name=name,
        mime_type="application/pdf",
        folder_id="folder",
        content=b"%PDF-fake",
    )


def _page_response(page_number: int, *, text=None, confidence: float = 0.9, error_message=""):
    if text is None:
        text = f"page-{page_number}"
    ft = SimpleNamespace(
        text=text,
        pages=[SimpleNamespace(confidence=confidence)],
    )
    return SimpleNamespace(
        context=SimpleNamespace(page_number=page_number),
        error=SimpleNamespace(message=error_message),
        full_text_annotation=ft,
    )


def _fake_client(
    total_pages: int,
    *,
    texts=None,
    confidences=None,
    page_errors=None,
    file_error: str = "",
    no_page_responses: bool = False,
    raise_on_call: int | None = None,
):
    calls: list[list[int]] = []
    page_errors = page_errors or {}

    def batch_annotate_files(*, requests):
        pages = list(requests[0].pages)
        calls.append(pages)
        if raise_on_call is not None and len(calls) == raise_on_call:
            raise RuntimeError("vision unavailable")
        page_responses = []
        if not no_page_responses:
            for page in pages:
                if page in page_errors:
                    page_responses.append(
                        _page_response(
                            page, text="", confidence=0.0, error_message=page_errors[page]
                        )
                    )
                elif total_pages > 0 and page > total_pages:
                    continue
                else:
                    text = texts[page] if texts is not None else f"page-{page}"
                    confidence = confidences[page] if confidences is not None else 0.9
                    page_responses.append(_page_response(page, text=text, confidence=confidence))
        fr = SimpleNamespace(
            responses=page_responses,
            total_pages=total_pages,
            error=SimpleNamespace(message=file_error),
        )
        return SimpleNamespace(responses=[fr])

    client = MagicMock()
    client.batch_annotate_files.side_effect = batch_annotate_files
    return client, calls


def _log_calls(fake_logger):
    return (
        fake_logger.info.call_args_list
        + fake_logger.warning.call_args_list
        + fake_logger.error.call_args_list
    )


def _log_messages(fake_logger, step: str) -> list[str]:
    return [
        call.args[0]
        for call in _log_calls(fake_logger)
        if call.kwargs.get("extra", {}).get("step") == step
    ]


def _run_engine(client, *, max_pdf_pages: int = 30, engine_cls=VisionOcrEngine):
    with patch("src.ocr.vision.vision.ImageAnnotatorClient", return_value=client):
        engine = engine_cls(OcrConfig(max_pdf_pages=max_pdf_pages))
    with patch("src.ocr.vision.logger") as fake_logger:
        result = engine.extract_text(_pdf_file())
    return result, fake_logger


def test_v1_reads_all_twelve_pages_in_chunks():
    confidences = {p: 0.5 + p * 0.01 for p in range(1, 13)}
    client, calls = _fake_client(12, confidences=confidences)

    result, _ = _run_engine(client)

    assert calls == [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12]]
    assert result.raw_text == "\n".join(f"page-{p}" for p in range(1, 13))
    assert result.page_count == 12
    assert result.confidence == pytest.approx(sum(confidences.values()) / 12)
    assert result.error is None


def test_v2_three_pages_single_request_and_no_error_for_missing_pages():
    client, calls = _fake_client(3, page_errors={4: "no page 4", 5: "no page 5"})

    result, fake_logger = _run_engine(client)

    assert calls == [[1, 2, 3, 4, 5]]
    assert result.raw_text == "\n".join(f"page-{p}" for p in range(1, 4))
    assert _log_messages(fake_logger, "ocr_pdf_error") == []


def test_v3_page_cap_stops_and_warns():
    client, calls = _fake_client(12)

    result, fake_logger = _run_engine(client, max_pdf_pages=7)

    assert calls == [[1, 2, 3, 4, 5], [6, 7]]
    assert result.raw_text == "\n".join(f"page-{p}" for p in range(1, 8))
    warnings = _log_messages(fake_logger, "ocr_pdf_page_cap")
    assert len(warnings) == 1
    assert "12" in warnings[0]
    assert "7" in warnings[0]


def test_v4_file_error_is_logged_and_returns_empty_text():
    client, _ = _fake_client(0, file_error="bad pdf", no_page_responses=True)

    result, fake_logger = _run_engine(client)

    assert result.raw_text == ""
    assert result.error is None
    warnings = _log_messages(fake_logger, "ocr_pdf_error")
    assert len(warnings) == 1
    assert "bad pdf" in warnings[0]


def test_v5_page_error_is_skipped_and_counted():
    client, _ = _fake_client(3, page_errors={2: "page 2 unreadable"})

    result, fake_logger = _run_engine(client)

    assert result.raw_text == "page-1\npage-3"
    warnings = _log_messages(fake_logger, "ocr_pdf_error")
    assert len(warnings) == 1
    assert "1 件" in warnings[0]


def test_v6_second_chunk_failure_keeps_first_pages_and_logs():
    client, calls = _fake_client(12, raise_on_call=2)

    result, fake_logger = _run_engine(client)

    assert calls == [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]]
    assert result.raw_text == "\n".join(f"page-{p}" for p in range(1, 6))
    assert result.error is None
    errors = _log_messages(fake_logger, "ocr_pdf_chunk_error")
    assert len(errors) == 1


def test_v7_first_request_failure_returns_error():
    client, calls = _fake_client(12, raise_on_call=1)

    result, _ = _run_engine(client)

    assert calls == [[1, 2, 3, 4, 5]]
    assert result.error is not None
    assert result.raw_text == ""


def test_v8_unknown_total_pages_reads_only_once():
    client, calls = _fake_client(0)

    result, _ = _run_engine(client)

    assert calls == [[1, 2, 3, 4, 5]]
    assert result.raw_text == "\n".join(f"page-{p}" for p in range(1, 6))


def test_v9_cap_below_five_limits_first_request():
    client, calls = _fake_client(12)

    _run_engine(client, max_pdf_pages=3)

    assert calls == [[1, 2, 3]]


def test_v10_document_engine_reads_all_pages():
    client, calls = _fake_client(12)

    result, _ = _run_engine(client, engine_cls=VisionDocumentOcrEngine)

    assert calls == [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12]]
    assert result.engine == "vision_document"


def test_v11_error_message_is_cut_to_200_characters():
    message = "A" * 500
    client, _ = _fake_client(0, file_error=message, no_page_responses=True)

    _, fake_logger = _run_engine(client)

    warnings = _log_messages(fake_logger, "ocr_pdf_error")
    assert len(warnings) == 1
    assert "A" * 200 in warnings[0]
    assert "A" * 201 not in warnings[0]


def test_v12_logs_do_not_contain_ocr_text():
    secret = "架空ストア秘匿テキスト98765円"
    texts = {p: f"{secret}-{p}" for p in range(1, 13)}
    client, _ = _fake_client(12, texts=texts)

    result, fake_logger = _run_engine(client)

    assert result.raw_text.startswith(secret)
    for call in _log_calls(fake_logger):
        assert secret not in str(call)
