"""出力の上限で途切れた答えの見分けのテスト（仕様 §7.2）"""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from src.ai.gemini import GeminiExtractor
from src.config import AiConfig
from src.models import DriveFile, OcrResult


def _response(
    text: str,
    finish_reason: str = "STOP",
    *,
    output_tokens: int = 2040,
    thinking_tokens: int = 100,
    has_candidates: bool = True,
):
    candidates = []
    if has_candidates:
        candidates.append(SimpleNamespace(finish_reason=SimpleNamespace(name=finish_reason)))
    return SimpleNamespace(
        text=text,
        candidates=candidates,
        usage_metadata=SimpleNamespace(
            prompt_token_count=100,
            candidates_token_count=output_tokens,
            thoughts_token_count=thinking_tokens,
        ),
    )


def _extractor(config: AiConfig | None = None, *, response=None, side_effect=None):
    client = MagicMock()
    if side_effect is not None:
        client.models.generate_content.side_effect = side_effect
    else:
        client.models.generate_content.return_value = response
    with patch("src.ai.gemini.genai.Client", return_value=client):
        extractor = GeminiExtractor(config or AiConfig(), api_key="fake")
    return extractor, client


def _pdf_file(name: str = "a.pdf") -> DriveFile:
    return DriveFile(
        file_id="f1",
        file_name=name,
        mime_type="application/pdf",
        folder_id="folder",
        content=b"%PDF-fake",
    )


def _ocr() -> OcrResult:
    return OcrResult(raw_text="架空ストア 合計 100円", engine="vision", confidence=0.9)


def _ai_truncated_warnings(fake_logger) -> list[str]:
    return [
        call.args[0]
        for call in fake_logger.warning.call_args_list
        if call.kwargs.get("extra", {}).get("step") == "ai_truncated"
    ]


def test_t1_extract_from_file_truncated_pdf():
    response = _response('[{"date": "2026-01-0', "MAX_TOKENS", output_tokens=2040)
    extractor, _ = _extractor(AiConfig(max_tokens=2048), response=response)
    with patch("src.ai.gemini.logger") as fake_logger:
        items = extractor.extract_from_file(_pdf_file("a.pdf"))

    assert items == []
    assert extractor.last_extraction_error == "truncated"
    warnings = _ai_truncated_warnings(fake_logger)
    assert len(warnings) == 1
    assert "a.pdf" in warnings[0]
    assert "上限=" in warnings[0]


def test_t2_extract_receipt_data_truncated():
    response = _response('[{"date": "2026-01-0', "MAX_TOKENS", output_tokens=2040)
    extractor, _ = _extractor(AiConfig(), response=response)
    with patch("src.ai.gemini.logger") as fake_logger:
        items = extractor.extract_receipt_data(_ocr(), "a.jpg")

    assert items == []
    assert extractor.last_extraction_error == "truncated"
    assert len(_ai_truncated_warnings(fake_logger)) == 1


def test_t3_broken_json_with_stop_is_parse_error():
    response = _response('{"broken": ', "STOP")
    extractor, _ = _extractor(AiConfig(), response=response)
    with patch("src.ai.gemini.logger") as fake_logger:
        items = extractor.extract_receipt_data(_ocr(), "a.jpg")

    assert items == []
    assert extractor.last_extraction_error == "parse_error"
    assert _ai_truncated_warnings(fake_logger) == []


def test_t4_valid_json_with_max_tokens_returns_items_without_warning():
    text = '[{"date": "2026-01-02", "amount": 100, "confidence": 0.9}]'

    file_extractor, _ = _extractor(AiConfig(), response=_response(text, "MAX_TOKENS"))
    with patch("src.ai.gemini.logger") as fake_logger:
        items = file_extractor.extract_from_file(_pdf_file("a.pdf"))
    assert len(items) == 1
    assert file_extractor.last_extraction_error is None
    assert _ai_truncated_warnings(fake_logger) == []

    text_extractor, _ = _extractor(AiConfig(), response=_response(text, "MAX_TOKENS"))
    with patch("src.ai.gemini.logger") as fake_logger:
        items = text_extractor.extract_receipt_data(_ocr(), "a.jpg")
    assert len(items) == 1
    assert text_extractor.last_extraction_error is None
    assert _ai_truncated_warnings(fake_logger) == []


def test_t5_api_exception_is_api_error():
    extractor, _ = _extractor(AiConfig(), side_effect=RuntimeError("boom"))
    with patch("src.ai.gemini.logger") as fake_logger:
        items = extractor.extract_from_file(_pdf_file("a.pdf"))

    assert items == []
    assert extractor.last_extraction_error == "api_error"
    assert _ai_truncated_warnings(fake_logger) == []


def test_t6_missing_finish_reason_and_broken_json_is_parse_error():
    response = _response('{"broken": ', has_candidates=False)
    extractor, _ = _extractor(AiConfig(), response=response)
    with patch("src.ai.gemini.logger") as fake_logger:
        items = extractor.extract_receipt_data(_ocr(), "a.jpg")

    assert items == []
    assert extractor.last_call_info["finish_reason"] is None
    assert extractor.last_extraction_error == "parse_error"
    assert _ai_truncated_warnings(fake_logger) == []
