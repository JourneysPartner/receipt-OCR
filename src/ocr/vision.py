"""Google Cloud Vision API による OCR"""

from google.cloud import vision

from src.config import OcrConfig
from src.logging.logger import setup_logger
from src.models import DriveFile, OcrResult
from src.ocr.base import OcrEngine

logger = setup_logger()

# 同期の files:annotate は 1 回 5 ページまで（公式の上限）。
VISION_PAGES_PER_REQUEST = 5
_ERROR_TEXT_LIMIT = 200


class VisionOcrEngine(OcrEngine):
    def __init__(self, config: OcrConfig):
        self._config = config
        self._client = vision.ImageAnnotatorClient()

    def extract_text(self, file: DriveFile) -> OcrResult:
        try:
            if file.mime_type == "application/pdf":
                return self._from_pdf(file)
            return self._from_image(file)
        except Exception as e:
            logger.error(
                f"OCR失敗: {file.file_name}: {e}", extra={"step": "ocr", "file_id": file.file_id}
            )
            return OcrResult(raw_text="", engine="vision", confidence=0.0, error=str(e))

    def _from_image(self, file: DriveFile) -> OcrResult:
        image = vision.Image(content=file.content)
        resp = self._client.text_detection(image=image)
        if resp.error.message:
            return OcrResult(raw_text="", engine="vision", confidence=0.0, error=resp.error.message)
        anns = resp.text_annotations
        if not anns:
            return OcrResult(raw_text="", engine="vision", confidence=0.0)
        conf = self._page_confidence(resp)
        logger.info(
            f"画像OCR: {file.file_name} ({len(anns[0].description)} chars)",
            extra={"step": "ocr", "file_id": file.file_id},
        )
        return OcrResult(raw_text=anns[0].description, engine="vision", confidence=conf)

    def _annotate_pdf_pages(
        self, file: DriveFile, pages: list[int]
    ) -> tuple[list[str], float, int, int, list[str]]:
        """pages（5 以下）を 1 回で読む。

        戻り: (ページの文字の並び, 信頼度の合計, 信頼度を数えたページ数, total_pages,
        誤りの文の並び)。例外はそのまま上げる。
        """
        ic = vision.InputConfig(content=file.content, mime_type="application/pdf")
        feat = vision.Feature(type_=vision.Feature.Type.DOCUMENT_TEXT_DETECTION)
        req = vision.AnnotateFileRequest(
            input_config=ic,
            features=[feat],
            pages=pages,
        )
        resp = self._client.batch_annotate_files(requests=[req])
        texts: list[str] = []
        total_conf, conf_pages, total = 0.0, 0, 0
        errors: list[str] = []
        for fr in resp.responses:
            total = max(total, int(getattr(fr, "total_pages", 0) or 0))
            file_error = getattr(fr, "error", None)
            file_error_message = getattr(file_error, "message", "") if file_error else ""
            if file_error_message:
                errors.append(file_error_message)
            for pr in fr.responses:
                page_error = getattr(pr, "error", None)
                page_error_message = getattr(page_error, "message", "") if page_error else ""
                if page_error_message:
                    context = getattr(pr, "context", None)
                    page_number = getattr(context, "page_number", 0) if context else 0
                    if page_number == 0 or total == 0 or page_number <= total:
                        errors.append(page_error_message)
                    continue
                ft = pr.full_text_annotation
                if ft and ft.text:
                    texts.append(ft.text)
                    for p in ft.pages:
                        if p.confidence:
                            total_conf += p.confidence
                            conf_pages += 1
        return texts, total_conf, conf_pages, total, errors

    def _from_pdf(self, file: DriveFile) -> OcrResult:
        cap = max(1, self._config.max_pdf_pages)
        first = list(range(1, min(VISION_PAGES_PER_REQUEST, cap) + 1))
        # 1 回目の失敗はそのまま上げる（extract_text の except で OCR 失敗。N6）。
        texts, conf_sum, conf_pages, total, errors = self._annotate_pdf_pages(file, first)
        last = min(total, cap)
        next_page = first[-1] + 1
        while next_page <= last:
            pages = list(range(next_page, min(next_page + VISION_PAGES_PER_REQUEST - 1, last) + 1))
            try:
                part_texts, part_conf, part_pages, _, part_errors = self._annotate_pdf_pages(
                    file, pages
                )
            except Exception as e:
                # 2 回目以降の失敗はそれまでのページの文字を残す（N6）。
                logger.error(
                    f"PDF OCR の続きが読めません: {file.file_name} "
                    f"{pages[0]}〜{pages[-1]} ページ: {type(e).__name__}",
                    extra={"step": "ocr_pdf_chunk_error", "file_id": file.file_id},
                )
                break
            texts.extend(part_texts)
            conf_sum += part_conf
            conf_pages += part_pages
            errors.extend(part_errors)
            next_page = pages[-1] + 1
        if total > cap:
            logger.warning(
                f"PDF OCR: {file.file_name} は {total} ページ。{cap} ページまで読みました",
                extra={"step": "ocr_pdf_page_cap", "file_id": file.file_id},
            )
        if errors:
            logger.warning(
                f"PDF OCR の誤り: {file.file_name} {len(errors)} 件: "
                f"{errors[0][:_ERROR_TEXT_LIMIT]}",
                extra={"step": "ocr_pdf_error", "file_id": file.file_id},
            )
        combined = "\n".join(texts)
        avg = conf_sum / conf_pages if conf_pages else 0.0
        logger.info(
            f"PDF OCR: {file.file_name} ({conf_pages} pages / 全 {total} ページ)",
            extra={"step": "ocr", "file_id": file.file_id},
        )
        return OcrResult(
            raw_text=combined, engine="vision", confidence=avg, page_count=max(conf_pages, 1)
        )

    @staticmethod
    def _page_confidence(resp) -> float:
        try:
            pages = resp.full_text_annotation.pages
            confs = [p.confidence for p in pages if p.confidence]
            return sum(confs) / len(confs) if confs else 0.5
        except AttributeError:
            return 0.5


class VisionDocumentOcrEngine(VisionOcrEngine):
    """Vision API の DOCUMENT_TEXT_DETECTION を使う強化版。
    手書き文字に対して通常の text_detection より読み取りが強いケースがある。
    フォールバック OCR の候補として使う。
    """

    def _from_image(self, file: DriveFile) -> OcrResult:
        image = vision.Image(content=file.content)
        resp = self._client.document_text_detection(image=image)
        if resp.error.message:
            return OcrResult(
                raw_text="",
                engine="vision_document",
                confidence=0.0,
                error=resp.error.message,
            )
        ft = resp.full_text_annotation
        text = ft.text if ft and ft.text else ""
        if not text:
            anns = resp.text_annotations
            if anns:
                text = anns[0].description
        if not text:
            return OcrResult(raw_text="", engine="vision_document", confidence=0.0)
        conf = self._page_confidence(resp)
        logger.info(
            f"画像OCR(document): {file.file_name} ({len(text)} chars)",
            extra={"step": "ocr", "file_id": file.file_id},
        )
        return OcrResult(raw_text=text, engine="vision_document", confidence=conf)

    def extract_text(self, file: DriveFile) -> OcrResult:
        # PDF は親クラスと同じく DOCUMENT_TEXT_DETECTION を使うので
        # 親実装をそのまま流用する。engine 名だけ差し替える。
        result = super().extract_text(file)
        if not result.error:
            result.engine = "vision_document"
        return result
