"""PDF の細かさ（media_resolution）のテスト（仕様 §7.3）"""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from google.genai import types

from src.ai import prompts
from src.ai.gemini import GeminiExtractor
from src.config import AiConfig
from src.models import DriveFile, OcrResult


def _response(text: str = '[{"amount": 100, "confidence": 0.9}]'):
    return SimpleNamespace(
        text=text,
        candidates=[SimpleNamespace(finish_reason=SimpleNamespace(name="STOP"))],
        usage_metadata=SimpleNamespace(
            prompt_token_count=11,
            candidates_token_count=5,
            thoughts_token_count=3,
        ),
    )


def _ocr() -> OcrResult:
    return OcrResult(raw_text="架空ストア 合計 100円", engine="fake", confidence=0.9)


def _file(mime_type: str = "application/pdf", name: str = "a.pdf") -> DriveFile:
    return DriveFile(
        file_id="f1",
        file_name=name,
        mime_type=mime_type,
        folder_id="folder",
        content=b"data",
    )


def _extractor_and_client(**config_kwargs):
    client = MagicMock()
    client.models.generate_content.return_value = _response()
    with patch("src.ai.gemini.genai.Client", return_value=client):
        extractor = GeminiExtractor(AiConfig(**config_kwargs), api_key="fake")
    return extractor, client


def _file_request(**config_kwargs):
    extractor, client = _extractor_and_client(**config_kwargs)
    extractor.extract_from_file(_file())
    kwargs = client.models.generate_content.call_args.kwargs
    return kwargs["config"], kwargs["contents"]


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("high", types.MediaResolution.MEDIA_RESOLUTION_HIGH),
        ("medium", types.MediaResolution.MEDIA_RESOLUTION_MEDIUM),
        ("low", types.MediaResolution.MEDIA_RESOLUTION_LOW),
    ],
)
def test_r1_pdf_sends_the_selected_media_resolution(value, expected):
    config, _ = _file_request(pdf_media_resolution=value)
    assert config.media_resolution == expected


def test_r2_pdf_default_sends_no_media_resolution_and_same_other_fields():
    high_config, _ = _file_request(pdf_media_resolution="high")
    default_config, _ = _file_request(pdf_media_resolution=None)

    assert default_config.media_resolution is None
    for field_name in (
        "max_output_tokens",
        "temperature",
        "thinking_config",
        "system_instruction",
    ):
        assert getattr(default_config, field_name) == getattr(high_config, field_name)


@pytest.mark.parametrize(
    ("mime_type", "name"),
    [("image/jpeg", "a.jpg"), ("image/png", "b.png"), ("image/webp", "c.webp")],
)
def test_r3_images_never_send_media_resolution(mime_type, name):
    extractor, client = _extractor_and_client(pdf_media_resolution="high")
    extractor.extract_from_file(_file(mime_type=mime_type, name=name))

    config = client.models.generate_content.call_args.kwargs["config"]
    assert config.media_resolution is None


def test_r4_text_reading_never_sends_media_resolution():
    extractor, client = _extractor_and_client(pdf_media_resolution="high")
    extractor.extract_receipt_data(_ocr(), "a.jpg")

    config = client.models.generate_content.call_args.kwargs["config"]
    assert config.media_resolution is None


def test_r5_contents_are_the_same_for_high_and_default():
    _, high_contents = _file_request(pdf_media_resolution="high")
    _, default_contents = _file_request(pdf_media_resolution=None)

    assert high_contents == default_contents
    assert len(high_contents) == 2
    part = high_contents[0]
    assert part.inline_data.data == b"data"
    assert part.inline_data.mime_type == "application/pdf"
    assert getattr(part, "media_resolution", None) is None
    assert high_contents[1] == prompts.image_user_message("v3", "a.pdf")
