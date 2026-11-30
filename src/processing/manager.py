"""
処理オーケストレーター
マスターシート起点で全顧客を順次処理する。
顧客ごとの処理結果を集計し、マスターF列に詳細な状態を書き戻す。
"""

import threading
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from src.ai.base import AiExtractor
from src.ai.gemini import RETRY_SUPPORTED_MIMES
from src.config import AppConfig
from src.drive.client import DriveClient
from src.logging.logger import setup_logger
from src.models import (
    AiLogRecord,
    CorrectedItem,
    CustomerResult,
    CustomerRow,
    DriveFile,
    OcrResult,
    ProcessRecord,
    ProcessStatus,
    ReceiptDetails,
    ReceiptItem,
)
from src.ocr.base import OcrEngine
from src.processing.duplicates import (
    SAME_FILE_DUPLICATE_NOTE,
    ReceiptSource,
    cross_file_duplicate_note,
    description_line,
    details_of,
    is_same_voucher,
    same_file_duplicate_indices,
    source_of,
)
from src.processing.planning import FilePlan, PlannedRow
from src.processing.reading import FileReading, ReadResources, read_file_dual
from src.processing.reconcile import (
    LABEL_COUNT,
    LABEL_DATE,
    LABEL_READ,
    LABEL_REREAD,
    ItemDecision,
    assign_review_amounts,
    merge_second_reader,
    readings_text,
    reconcile,
    second_reader_reason,
)
from src.rules.amount_validation import AmountValidation, build_review_label, validate_amount
from src.rules.corrections import RuleCorrector
from src.sheets.client import CashbookClient, MasterSheetClient, RowRequest, RowWrite
from src.sheets.run_lock import RunLock, RunLockLostError

logger = setup_logger()
JST = timezone(timedelta(hours=9))

# 要確認の行で、読み手の間で金額が合って M 列に書いたときに、O 列と AI 詳細ログへ
# 今の文の後ろに足す文（仕様 review_amount §5）。
REVIEW_AMOUNT_NOTE = "金額は読み手の間で一致（M 列に記入）"


def _has_numbered_marks(file_id: str, processed_keys: set[str]) -> bool:
    """このファイルの番号 0 以上の処理済みの印があるか（`:-1` は数えない）。"""
    prefix = f"{file_id}:"
    for key in processed_keys:
        if key.startswith(prefix) and key[len(prefix) :].isdigit():
            return True
    return False


def _timing_value(timings: dict[str, int], key: str) -> str:
    """所要の 1 段を文にする。呼ばなかった段は `-`（§8）。"""
    value = timings.get(key)
    return "-" if value is None else str(int(value))


def _file_timing_line(
    file_name: str,
    timings: dict[str, int],
    wait_ms: int,
    write_ms: int,
    retries: int,
) -> str:
    """1 ファイルの所要の行（§8）。ファイル名と数字だけ（P14）。"""
    return (
        f"所要: {file_name} "
        f"DL={_timing_value(timings, 'download')}ms "
        f"OCR={_timing_value(timings, 'ocr')}ms "
        f"画像={_timing_value(timings, 'image')}ms "
        f"文字={_timing_value(timings, 'text')}ms "
        f"もう1人={_timing_value(timings, 'second')}ms "
        f"読み計={_timing_value(timings, 'total')}ms "
        f"待ち={max(0, int(wait_ms))}ms "
        f"書き={max(0, int(write_ms))}ms "
        f"送り直し={retries}"
    )


def _seconds(ms: int) -> str:
    """ミリ秒を、小数 1 桁の秒にする（§8）。"""
    return f"{max(0, int(ms)) / 1000:.1f}"


class ProcessingManager:
    def __init__(
        self,
        config: AppConfig,
        drive: DriveClient,
        master: MasterSheetClient,
        ocr: OcrEngine,
        ai: AiExtractor,
        corrector: RuleCorrector,
        second_ai: AiExtractor | None = None,
        read_resources_factory: Callable[[], ReadResources] | None = None,
    ):
        self._config = config
        self._drive = drive
        self._master = master
        self._ocr = ocr
        self._ai = ai
        self._corrector = corrector
        # 形 B のもう 1 人の読み手。None なら今までどおり（N1）。
        self._second_ai = second_ai
        # 並行の道（§5.3）で、読みの係がスレッドごとに作る資源の工場。None のときは
        # 並行の道を通らない（P1）。この歩ではまだ使わない。
        self._read_resources_factory = read_resources_factory
        self._second_reader_called_files = 0
        self._second_reader_matched_items = 0
        # 顧客ごとの (読みの合計 ms, 書きの合計 ms)。customer_timing に使う（§8）。
        self._customer_file_timings: list[tuple[int, int]] = []
        # まとめの組の書きの合計 ms（§8）。`customer_timing` の書き合計に足す。
        self._customer_group_write_ms = 0
        # いま処理している顧客の名乗り（Drive の書き換えの直前の確かめに使う。
        # dry_run では None）。_process_customer の finally で戻す。
        self._current_lock: RunLock | None = None

    # ── 全顧客処理 ─────────────────────────────────
    def run(self) -> dict:
        self._second_reader_called_files = 0
        self._second_reader_matched_items = 0
        summary = {
            "total_customers": 0,
            "processed_customers": 0,
            "skipped_customers": 0,
            "error_customers": 0,
            "total_items": 0,
            # validate 用の予定件数
            "planned_success": 0,
            "planned_low_confidence": 0,
            "planned_manual_entry": 0,
            "planned_errors": 0,
            "planned_skipped": 0,
            # 実行モードを残す（後で集計ログに出す）
            "run_mode": self._config.runtime.run_mode,
            "target_scope": self._config.runtime.target_scope,
        }

        customers = self._master.read_customer_rows()

        # selected の場合は対象1顧客に絞る
        rt = self._config.runtime
        if rt.is_selected:
            customers = [self._select_target_customer(customers, rt.target_row)]
            logger.info(
                f"selected mode: 対象顧客 row={customers[0].row_number} "
                f"name={customers[0].customer_name!r}",
                extra={"step": "runtime_select"},
            )

        # ジョブ開始ログ
        logger.info(
            f"ジョブ開始: run_mode={rt.run_mode}, target_scope={rt.target_scope}, "
            f"target_row={rt.target_row}, 対象顧客数={len(customers)}",
            extra={"step": "job_runtime"},
        )

        target = self._config.master.target_entry_type

        for cust in customers:
            summary["total_customers"] += 1

            if cust.entry_type != target:
                logger.info(
                    f"スキップ（記帳区分={cust.entry_type}）: {cust.customer_name}",
                    extra={"step": "customer_skip"},
                )
                summary["skipped_customers"] += 1
                continue

            if not cust.folder_url.strip():
                logger.warning(
                    f"フォルダURL未設定: {cust.customer_name}", extra={"step": "customer_skip"}
                )
                if not rt.is_validate:
                    now = datetime.now(JST).isoformat()
                    try:
                        self._master.update_customer_status(
                            cust.row_number, "スキップ / フォルダURL未設定", now
                        )
                    except Exception:
                        pass
                summary["skipped_customers"] += 1
                continue

            # G列（シートリンク）未設定ならスキップ。
            # 新規作成はせず、マスターに明確な状態を書き戻して人間対応に委ねる。
            if not cust.has_cashbook:
                logger.warning(
                    f"シートURL未設定: {cust.customer_name} "
                    "(手動で出納帳作成しG列に記入してください)",
                    extra={"step": "customer_skip_no_sheet"},
                )
                if not rt.is_validate:
                    now = datetime.now(JST).isoformat()
                    try:
                        self._master.update_customer_status(
                            cust.row_number, "スキップ / シートURL未設定", now
                        )
                    except Exception:
                        pass
                summary["skipped_customers"] += 1
                continue

            try:
                result = self._process_customer(cust)
                summary["processed_customers"] += 1
                summary["total_items"] += result.total_processed
                # validate 集計（dry_run 時も結果は CustomerResult に詰まっている前提だが、
                # 現実装では _process_customer 経由の dry_run 経路で 0 件になることもあるので、
                # ここでは _process_file 単位の計上ではなく "計画件数" を別途取りたい）
                summary["planned_success"] += result.success
                summary["planned_low_confidence"] += result.low_confidence
                summary["planned_manual_entry"] += result.manual_entry
                summary["planned_errors"] += result.errors
                summary["planned_skipped"] += result.skipped
            except Exception as e:
                summary["error_customers"] += 1
                logger.error(
                    f"顧客処理失敗: {cust.customer_name}: {e}",
                    extra={"step": "customer_error"},
                    exc_info=True,
                )
                if not rt.is_validate:
                    now = datetime.now(JST).isoformat()
                    try:
                        self._master.update_customer_status(
                            cust.row_number,
                            f"エラー: {str(e)[:50]}",
                            now,
                        )
                    except Exception:
                        pass

        if rt.is_validate:
            logger.info(
                f"VALIDATE 集計: success予定={summary['planned_success']}, "
                f"low_conf予定={summary['planned_low_confidence']}, "
                f"manual_entry予定={summary['planned_manual_entry']}, "
                f"skipped={summary['planned_skipped']}, "
                f"error予定={summary['planned_errors']}",
                extra={"step": "validate_summary"},
            )
        if self._second_ai is not None:
            logger.info(
                "もう1人の読み手のまとめ: "
                f"呼んだファイル={self._second_reader_called_files}, "
                f"もう1人で合った明細={self._second_reader_matched_items}",
                extra={"step": "second_reader_summary"},
            )
        logger.info(f"全顧客処理完了: {summary}", extra={"step": "summary"})
        return summary

    @staticmethod
    def _select_target_customer(customers, target_row: int | None):
        """selected モード時に対象 1 顧客を抽出する。
        - target_row が None / マッチ無し / 顧客行ではない場合は ValueError
        """
        if target_row is None:
            raise ValueError("TARGET_ROW が指定されていません (selected モード)")
        for c in customers:
            if c.row_number == target_row:
                if not c.customer_name.strip():
                    raise ValueError(f"指定行 {target_row} の顧客名が空欄です")
                return c
        raise ValueError(
            f"指定行 {target_row} に有効な顧客行が見つかりません "
            f"(マスター読み取り対象は data_start_row 以降)"
        )

    # ── 重複の判断（仕様 §3・§5・§6） ─────────────────────
    def _load_duplicate_sources(self, cb: CashbookClient) -> list[ReceiptSource]:
        """同じ顧客の処理管理から、照らす相手（§6.1）を読む。

        読めないときは例外にして、その顧客を止める（§11.5）。空として続けない。
        """
        records = cb.get_duplicate_candidates()
        if not isinstance(records, list):
            return []
        sources: list[ReceiptSource] = []
        for record in records:
            details = getattr(record, "details", None)
            index = getattr(record, "receipt_index", None)
            if not isinstance(details, ReceiptDetails) or not isinstance(index, int):
                continue
            sources.append(
                source_of(
                    str(getattr(record, "file_id", "")),
                    str(getattr(record, "file_name", "")),
                    index,
                    details,
                )
            )
        return sources

    @staticmethod
    def _details_for_items(
        items: list[ReceiptItem],
        text_items: list[ReceiptItem] | None = None,
        decisions: list[ItemDecision] | None = None,
    ) -> dict[int, ReceiptDetails]:
        """明細ごとの処理管理の値（仕様 §11.1）。

        組になった文字からの明細があるときだけ、画像からが空の `time`・`receipt_no`
        をそこから埋める。日付・金額・店名は画像からの値だけ。並びの位置で文字から
        の明細を借りない。組にならなかった明細は画像からの値だけ。
        """
        details: dict[int, ReceiptDetails] = {}
        texts = list(text_items or [])
        for index, item in enumerate(items):
            fallback = None
            if texts and decisions is not None and index < len(decisions):
                text_index = decisions[index].text_index
                if text_index is not None and text_index < len(texts):
                    fallback = texts[text_index]
            details[index] = details_of(item, fallback, fill=("time", "receipt_no"))
        return details

    @staticmethod
    def _cross_file_duplicates(
        file: DriveFile,
        details: dict[int, ReceiptDetails],
        indices: list[int],
        known: list[ReceiptSource],
    ) -> dict[int, ReceiptSource]:
        """別のファイルの明細と同じ証憑になる明細 → 重複元（§6.2）。"""
        duplicates: dict[int, ReceiptSource] = {}
        for index in indices:
            item = source_of(file.file_id, file.file_name, index, details[index])
            for source in known:
                if source.file_id == file.file_id:
                    continue
                if is_same_voucher(item, source):
                    duplicates[index] = source
                    break
        return duplicates

    def _log_duplicate_decisions(
        self,
        file: DriveFile,
        same_file: set[int],
        cross_file: dict[int, ReceiptSource],
    ) -> None:
        for index in sorted(same_file):
            logger.info(
                f"重複（同じファイル内）: {file.file_name}[{index}] → {SAME_FILE_DUPLICATE_NOTE}",
                extra={"step": "duplicate_decision", "file_id": file.file_id},
            )
        for index, source in sorted(cross_file.items()):
            logger.info(
                f"重複（別のファイル）: {file.file_name}[{index}] → {source.key}",
                extra={"step": "duplicate_decision", "file_id": file.file_id},
            )

    def _append_duplicate_records(
        self,
        file: DriveFile,
        cb: CashbookClient,
        details: dict[int, ReceiptDetails],
        cross_file: dict[int, ReceiptSource],
        now: str,
    ) -> tuple[dict[int, ReceiptSource], int]:
        """重複の明細は記帳せず、状態 `duplicate` の記録を 1 行ずつ書く（§6.2）。

        戻り値: (書けた明細 → 重複元, 書けなかった数)。1 件でも書けなければ、
        呼び出し側は `【重複】` と説明欄を付けない（§11.6）。
        """
        recorded: dict[int, ReceiptSource] = {}
        failed = 0
        for index, source in sorted(cross_file.items()):
            try:
                cb.append_process_record(
                    ProcessRecord(
                        file_id=file.file_id,
                        file_name=file.file_name,
                        receipt_index=index,
                        mime_type=file.mime_type,
                        processed_at=now,
                        status=ProcessStatus.DUPLICATE.value,
                        source_folder_id=file.folder_id,
                        details=details[index],
                        duplicate_of=source.key,
                    )
                )
            except RunLockLostError:
                raise
            except Exception as e:
                failed += 1
                logger.error(
                    f"重複の記録失敗: {file.file_name}[{index}]: {e}",
                    extra={"step": "duplicate_record_failed", "file_id": file.file_id},
                )
            else:
                recorded[index] = source
        return recorded, failed

    def _write_duplicate_descriptions(
        self,
        file: DriveFile,
        cross_file: dict[int, ReceiptSource],
    ) -> None:
        if not cross_file:
            return
        lines = [description_line(index, source) for index, source in sorted(cross_file.items())]
        self._ensure_lock_valid()
        try:
            self._drive.append_description_lines(file, lines)
        except RunLockLostError:
            raise
        except Exception as e:
            logger.error(
                f"説明欄の更新失敗: {file.file_name}: {e}",
                extra={"step": "description_failed", "file_id": file.file_id},
            )

    def _remember_booked(
        self,
        known: list[ReceiptSource],
        file: DriveFile,
        details: dict[int, ReceiptDetails],
        indices: list[int],
    ) -> None:
        """同じ実行の中で先に処理した明細も、後のファイルの照らす相手にする。"""
        for index in indices:
            known.append(source_of(file.file_id, file.file_name, index, details[index]))

    # ── 1顧客の処理 ────────────────────────────────
    def _process_customer(self, cust: CustomerRow) -> CustomerResult:
        customer_started = time.monotonic()
        self._customer_file_timings = []
        self._customer_group_write_ms = 0
        now_str = datetime.now(JST).isoformat()
        today = datetime.now(JST).strftime("%Y-%m-%d")

        logger.info(f"顧客処理開始: {cust.customer_name}", extra={"step": "customer_start"})

        cashbook_id = cust.spreadsheet_id
        if not cashbook_id:
            raise RuntimeError("出納帳スプレッドシートIDを取得できません")

        folder_id = cust.folder_id
        if not folder_id:
            raise RuntimeError("フォルダIDを取得できません")

        cb = CashbookClient(
            config=self._config.sheets,
            spreadsheet_id=cashbook_id,
            credentials_path=self._config.google_credentials_path,
        )

        # 見出しが違えば、マスターの「処理中」も含めて何も書かずに止める（D6）。
        # 顧客ごとに 1 回だけ、マスターを書く前に呼ぶ（§11.5）。dry_run では書かない。
        cb.ensure_log_sheets_exist(write=not self._config.dry_run)

        # 同じ出納帳を 2 つの実行が同時に記帳しないための名乗り（仕様 4.3）。
        # validate（dry_run）は名乗らない。マスターの「処理中」より前に立てる。
        self._current_lock = None
        lock: RunLock | None = None
        if not self._config.dry_run:
            rt = self._config.runtime
            lock = RunLock(
                cb,
                execution=rt.execution_name,
                request_id=rt.run_request_id,
            )
            lock.acquire()
            # 以後の出納帳・処理管理・AI ログへの書き込みの入口で名乗りを確かめる
            # （仕様 4.6 の 1）。
            cb.set_write_guard(lock.guard)
            self._current_lock = lock

        try:
            # validate モードではマスターのF/I列を実書き換えしない（運用混乱防止）
            if not self._config.runtime.is_validate:
                self._master.update_customer_status(cust.row_number, "処理中", now_str)

            ttl = self._config.reservation_ttl_minutes
            if not self._config.dry_run:
                cb.cleanup_stale_reservations(ttl_minutes=ttl)
                cb.recover_stale_written(ttl_minutes=ttl)

            # レシートファイル取得
            files = self._drive.list_files(folder_id)
            if not files:
                logger.info(
                    f"レシートなし: {cust.customer_name}", extra={"step": "customer_no_files"}
                )
                # 名乗りが切れていたら、マスターにも `done` にも書かない（仕様 4.7 の 2・
                # 4.8 の 3。10 分を過ぎて書くものが無かったときも完了にしない）。
                if lock is not None:
                    lock.ensure_valid()
                if not self._config.runtime.is_validate:
                    self._master.update_customer_status(
                        cust.row_number, "完了（対象なし）", now_str
                    )
                if lock is not None:
                    lock.finish("done", CustomerResult().to_status_string())
                return CustomerResult()

            processed_keys = cb.get_processed_keys()
            # 別のファイルの重複を照らす相手（§6.1）。同じ実行で先に処理した分も足していく。
            known_sources = self._load_duplicate_sources(cb)

            # 全ファイルを処理し、結果を集計（条件が揃ったときだけ読みを並行に、§5.3）
            workers = self._config.read_workers
            parallel = (
                workers > 1
                and self._read_resources_factory is not None
                and getattr(self._config.ai, "flow", "text_first") == "dual"
            )
            if parallel:
                total = self._process_files_parallel(
                    files, cb, processed_keys, today, now_str, known_sources, workers, lock=lock
                )
            else:
                total = CustomerResult()
                for file in files:
                    # 書きの単位の直前に合図する（仕様 4.5 の 5）
                    if lock is not None:
                        lock.heartbeat()
                    file_result = self._process_file(
                        file,
                        cb,
                        processed_keys,
                        today,
                        now_str,
                        known_receipts=known_sources,
                    )
                    total.success += file_result.success
                    total.low_confidence += file_result.low_confidence
                    total.manual_entry += file_result.manual_entry
                    total.skipped += file_result.skipped
                    total.errors += file_result.errors

            # 集計結果からF列の状態文字列を生成
            status_str = total.to_status_string()
            now_final = datetime.now(JST).isoformat()
            # 名乗りを失っていたら、マスターに完了を書かない（仕様 4.7 の 2・4.8 の 3。
            # 10 分を過ぎて書くものが無かったときも完了にしない）。
            if lock is not None:
                lock.ensure_valid()
            if not self._config.runtime.is_validate:
                self._master.update_customer_status(cust.row_number, status_str, now_final)

            logger.info(
                f"顧客処理完了: {cust.customer_name} → {status_str}",
                extra={"step": "customer_complete"},
            )
            grouped = parallel and not self._config.dry_run and self._config.write_group_files > 1
            self._log_customer_timing(
                customer_started,
                len(files),
                workers if parallel else 1,
                self._config.write_group_files if grouped else 1,
            )
            if lock is not None:
                lock.finish("done", status_str)
            return total
        except Exception as e:
            # 名乗りを立てた後は、どの出口でも 1 回だけ終わりを書く（仕様 4.5 の 8）
            if lock is not None:
                lock.finish("error", type(e).__name__)
            raise
        finally:
            self._current_lock = None

    def _ensure_lock_valid(self) -> None:
        """Drive の書き換えの直前に、名乗りが生きているか確かめる（仕様 4.6 の 1）。

        dry_run（lock が無い）では何もしない。
        """
        lock = self._current_lock
        if lock is not None:
            lock.guard()

    def _log_customer_timing(
        self,
        started: float,
        file_count: int,
        workers: int,
        group: int = 1,
    ) -> None:
        """顧客ごとの所要の行（§8）。ファイル名と数字だけ（P14）。"""
        elapsed_ms = max(0, int((time.monotonic() - started) * 1000))
        read_ms = sum(read for read, _write in self._customer_file_timings)
        write_ms = sum(write for _read, write in self._customer_file_timings)
        write_ms += self._customer_group_write_ms
        logger.info(
            f"所要（顧客）: ファイル={file_count} "
            f"全体={_seconds(elapsed_ms)}秒 "
            f"読み合計={_seconds(read_ms)}秒 "
            f"書き合計={_seconds(write_ms)}秒 "
            f"並行={workers} "
            f"まとめ={group}",
            extra={"step": "customer_timing"},
        )

    # ── 読みの並行（§5.3） ────────────────────────────
    def _process_files_parallel(
        self,
        files: list[DriveFile],
        cb: CashbookClient,
        processed_keys: set[str],
        today: str,
        now: str,
        known: list[ReceiptSource],
        workers: int,
        *,
        lock: RunLock | None = None,
    ) -> CustomerResult:
        """読みだけを `workers` 本で先に進め、判定から先は `files` の順に主スレッドで行う。

        読みの係は書き込みをしない（P3）。`processed_keys` は書き換えない。例外が出たら
        未着手の読みを取り消し、進行中の読みの終わりを待ってから同じ例外を上げ直す（P7）。
        """
        total = CustomerResult()
        local = threading.local()
        # まとめ書き（§7.3）。`WRITE_GROUP_FILES=1`・`dry_run` では今の道のまま。
        group = self._config.write_group_files
        grouped = group > 1 and not self._config.dry_run
        plans: list[FilePlan] = []

        def add(file_result: CustomerResult) -> None:
            total.success += file_result.success
            total.low_confidence += file_result.low_confidence
            total.manual_entry += file_result.manual_entry
            total.skipped += file_result.skipped
            total.errors += file_result.errors

        def flush() -> None:
            """たまった計画を 1 組として書く。空なら何もしない（§7.3）。"""
            if not plans:
                return
            batch = list(plans)
            plans.clear()
            # 組の書きの直前に合図する（仕様 4.5 の 5）
            if lock is not None:
                lock.heartbeat()
            add(self._commit_group(batch, cb))

        def resources() -> ReadResources:
            res = getattr(local, "res", None)
            if res is None:
                res = self._read_resources_factory()
                local.res = res
            return res

        def kind_of(file: DriveFile) -> str:
            """「skip」「text_first」「dual」のどれか（§5.2 の最初の 2 つの if と同じ）。"""
            if f"{file.file_id}:-1" in processed_keys:
                return "skip"
            if file.mime_type not in RETRY_SUPPORTED_MIMES:
                return "text_first"
            return "dual"

        def task(file: DriveFile, has_marks: bool) -> tuple[FileReading, float]:
            reading = read_file_dual(file, resources(), has_marks=has_marks)
            return reading, time.monotonic()  # 読み終わりの時刻（待ち時間の計算用）

        window = workers * 2
        futures: dict[int, tuple[Future, bool]] = {}  # ファイルの番号 → まだ受け取っていない読み
        next_submit = 0
        executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="read")
        try:
            for i, file in enumerate(files):
                # 先読み: 受け取っていない読みが window 本になるまで、順に出す
                while next_submit < len(files) and len(futures) < window:
                    candidate = files[next_submit]
                    if kind_of(candidate) == "dual":
                        marks = _has_numbered_marks(candidate.file_id, processed_keys)
                        futures[next_submit] = (executor.submit(task, candidate, marks), marks)
                    next_submit += 1
                kind = kind_of(file)
                if kind == "dual":
                    future, marks = futures.pop(i)
                    reading, finished = future.result()  # 読みの係の例外はここで上がる
                    wait_ms = int((time.monotonic() - finished) * 1000)
                    if grouped:
                        # 判定の直前に合図する（仕様 4.5 の 5）
                        if lock is not None:
                            lock.heartbeat()
                        plan = self._plan_file_dual(
                            file,
                            reading,
                            cb,
                            processed_keys,
                            today,
                            now,
                            known=known,
                            has_marks=marks,
                            wait_ms=wait_ms,
                        )
                        # 重複の元がまだ書いていない計画の中にあるなら、先にその組を
                        # 書き終える（元が書かれていないのに重複の記録だけが残るのを
                        # 防ぐ。W14・仕様 1.1）。
                        waiting_ids = {waiting.file.file_id for waiting in plans}
                        if any(
                            source.file_id in waiting_ids for source in plan.cross_file.values()
                        ):
                            flush()
                        plans.append(plan)
                        if len(plans) >= group:
                            flush()
                    else:
                        if lock is not None:
                            lock.heartbeat()
                        file_result = self._book_file_dual(
                            file,
                            reading,
                            cb,
                            processed_keys,
                            today,
                            now,
                            known=known,
                            has_marks=marks,
                            wait_ms=wait_ms,
                        )
                        add(file_result)
                else:
                    # skip も text_first も、先にたまっている組を書き終えてから
                    # 今の入口をそのまま呼ぶ（主スレッド・主の実体。W8）。
                    flush()
                    if lock is not None:
                        lock.heartbeat()
                    file_result = self._process_file(
                        file, cb, processed_keys, today, now, known_receipts=known
                    )
                    add(file_result)
            # ループの最後の組を書き終える（例外で抜けるときは呼ばない。W12）。
            flush()
        finally:
            # 未着手の読みを取り消し、進行中の読みの終わりを待つ（P7）。
            executor.shutdown(wait=True, cancel_futures=True)
        return total

    # ── 1ファイルの処理 ────────────────────────────────
    def _process_file(
        self,
        file: DriveFile,
        cb: CashbookClient,
        processed_keys: set[str],
        today: str,
        now: str,
        *,
        known_receipts: list[ReceiptSource] | None = None,
    ) -> CustomerResult:
        if getattr(self._config.ai, "flow", "text_first") == "dual":
            return self._process_file_dual(
                file, cb, processed_keys, today, now, known_receipts=known_receipts
            )
        return self._process_file_text_first(
            file, cb, processed_keys, today, now, known_receipts=known_receipts
        )

    def _process_file_text_first(
        self,
        file: DriveFile,
        cb: CashbookClient,
        processed_keys: set[str],
        today: str,
        now: str,
        *,
        known_receipts: list[ReceiptSource] | None = None,
    ) -> CustomerResult:
        result = CustomerResult()
        known = known_receipts if known_receipts is not None else []

        # ファイル単位スキップ
        if f"{file.file_id}:-1" in processed_keys:
            result.skipped = 1
            return result

        # ダウンロード
        try:
            file = self._drive.download_file(file)
        except RunLockLostError:
            raise
        except Exception as e:
            self._manual_entry(file, cb, f"DL失敗: {e}", today, now)
            result.manual_entry = 1
            return result

        # OCR
        ocr = self._ocr.extract_text(file)
        if ocr.error or not ocr.raw_text.strip():
            self._manual_entry(file, cb, f"OCR失敗: {ocr.error or 'テキスト空'}", today, now)
            result.manual_entry = 1
            return result

        # AI 抽出（OCRテキストから）
        items = self._ai.extract_receipt_data(ocr, file.file_name)
        first_extraction_error = self._ai.last_extraction_error
        first_extraction_count = len(items)

        # ── 抽出 retry ─────────────────────────────────────────
        # 初回抽出が 0 明細 / parse_error だった場合、Gemini multimodal で画像から再抽出
        extraction_retry_attempted = False
        extraction_retry_error: str | None = None
        extraction_retry_count = 0
        adopted_extraction_engine = "primary"
        if not items and self._config.ai.enable_extraction_retry:
            extraction_retry_attempted = True
            try:
                retry_extracted = self._ai.extract_from_file(file)
            except Exception as e:
                logger.error(
                    f"抽出retry例外: {file.file_name}: {e}",
                    extra={"step": "extraction_retry_error", "file_id": file.file_id},
                )
                retry_extracted = []
            extraction_retry_error = self._ai.last_extraction_error
            extraction_retry_count = len(retry_extracted)
            if retry_extracted:
                items = retry_extracted
                adopted_extraction_engine = "retry"
                logger.info(
                    f"AI抽出retry採用: {file.file_name} "
                    f"({first_extraction_error} → {extraction_retry_count}件)",
                    extra={"step": "extraction_retry_adopt", "file_id": file.file_id},
                )

        if not items:
            # 初回も retry もダメ → 抽出失敗 manual_entry
            ext_summary = self._format_extraction_memo(
                first_error=first_extraction_error,
                first_count=first_extraction_count,
                retry_attempted=extraction_retry_attempted,
                retry_error=extraction_retry_error,
                retry_count=extraction_retry_count,
                adopted=adopted_extraction_engine,
            )
            reason_label = self._extraction_failure_label(
                first_extraction_error, extraction_retry_attempted
            )
            self._manual_entry(
                file,
                cb,
                f"AI抽出失敗 ({first_extraction_error or 'unknown'}): {ext_summary}",
                today,
                now,
                short_label=reason_label,
            )
            result.manual_entry = 1
            return result

        corrected = [self._corrector.apply(it) for it in items]
        # 金額検証（OCR 候補との突合）
        validations = [validate_amount(it.amount, ocr.raw_text) for it in items]

        # 通常書き込みパスで AI詳細ログ memo に残す extraction 経路
        extraction_memo = self._format_extraction_memo(
            first_error=first_extraction_error,
            first_count=first_extraction_count,
            retry_attempted=extraction_retry_attempted,
            retry_error=extraction_retry_error,
            retry_count=extraction_retry_count,
            adopted=adopted_extraction_engine,
        )

        details_by_index = self._details_for_items(items)
        same_file_duplicates = same_file_duplicate_indices(items)

        if self._config.dry_run:
            # validate / dry_run: 書き込みは一切せず、判定のみで結果を集計する。
            # 予定件数を CustomerResult に詰めて返す（success/manual の候補件数が分かるよう）。
            cross_file = self._cross_file_duplicates(
                file, details_by_index, list(range(len(items))), known
            )
            self._log_duplicate_decisions(file, same_file_duplicates, cross_file)
            planned_success = 0
            planned_low = 0
            planned_manual = 0
            for i in range(len(corrected)):
                if i in cross_file:
                    continue
                v = validations[i]
                if v.should_manual_entry:
                    planned_manual += 1
                elif corrected[i].needs_review:
                    planned_low += 1
                else:
                    planned_success += 1
            result.success = planned_success
            result.low_confidence = planned_low
            result.manual_entry = planned_manual
            result.skipped = len(cross_file)
            self._remember_booked(
                known,
                file,
                details_by_index,
                [i for i in range(len(items)) if i not in cross_file],
            )
            logger.info(
                f"VALIDATE: {file.file_name} → "
                f"success予定={planned_success}, "
                f"low_conf予定={planned_low}, "
                f"manual予定={planned_manual}, "
                f"重複予定={len(cross_file)} "
                f"(total {len(corrected)} 明細, {extraction_memo})",
                extra={"step": "validate_file", "file_id": file.file_id},
            )
            return result

        # 未処理明細
        pending = [i for i in range(len(corrected)) if f"{file.file_id}:{i}" not in processed_keys]
        cross_file = self._cross_file_duplicates(file, details_by_index, pending, known)
        bookable = [i for i in pending if i not in cross_file]
        result.skipped = (len(corrected) - len(pending)) + len(cross_file)

        recorded: dict[int, ReceiptSource] = {}
        failed = 0
        if cross_file:
            recorded, failed = self._append_duplicate_records(
                file, cb, details_by_index, cross_file, now
            )
            result.errors += failed

        if not bookable:
            if cross_file:
                # 全部が重複で記録が 1 件でも書けなければ、説明欄に 1 行も足さない（§12.3）
                sources = {} if len(cross_file) == len(items) and failed else recorded
                self._write_duplicate_descriptions(file, sources)
                if len(cross_file) == len(items) and len(recorded) == len(cross_file):
                    self._rename_as_duplicate(file)
            return result

        # ── Gemini 再抽出（amount_validation NG 時の第二段） ─────
        # NG 明細が1件以上あればファイル単位で1回だけ Gemini multimodal に画像/PDFを直接渡す
        retry_items: list[ReceiptItem] = []
        retry_attempted = False
        if self._config.ai.enable_amount_validation_retry and any(
            validations[i].should_manual_entry for i in bookable
        ):
            retry_attempted = True
            try:
                retry_items = self._ai.extract_from_file(file)
                logger.info(
                    f"AI再抽出: {file.file_name} → {len(retry_items)} 明細",
                    extra={"step": "ai_retry", "file_id": file.file_id},
                )
            except Exception as e:
                logger.error(
                    f"AI再抽出例外: {file.file_name}: {e}",
                    extra={"step": "ai_retry_error", "file_id": file.file_id},
                )

        # 行予約（重複の明細は予約しない）。L〜P は予約と同じ 1 回の追記で書く（§11.4）。
        reservations = cb.reserve_rows(
            count=len(bookable),
            file_id=file.file_id,
            file_name=file.file_name,
            receipt_indices=bookable,
            details=details_by_index,
        )

        booked_indices: list[int] = []
        for (row, rid), idx in zip(reservations, bookable):
            primary_validation = validations[idx]
            cur_item = items[idx]
            cur_corrected = corrected[idx]
            cur_validation = primary_validation
            adopted_engine = "primary"
            retry_validation: AmountValidation | None = None
            duplicate_note = SAME_FILE_DUPLICATE_NOTE if idx in same_file_duplicates else None

            # 再抽出の採用判定: primary で NG だった明細だけ retry を試す
            if primary_validation.should_manual_entry and retry_items:
                retry_item = self._select_retry_item(retry_items, idx, len(items))
                if retry_item is not None:
                    rv = validate_amount(retry_item.amount, ocr.raw_text)
                    retry_validation = rv
                    if rv.is_valid:
                        # 採用: 再抽出結果で置き換え
                        cur_item = retry_item
                        cur_corrected = self._corrector.apply(retry_item)
                        cur_validation = rv
                        adopted_engine = "retry"
                        logger.info(
                            f"AI再抽出採用: {file.file_name}[{idx}] "
                            f"({primary_validation.status} → {rv.status})",
                            extra={"step": "ai_retry_adopt", "file_id": file.file_id},
                        )
                    else:
                        logger.info(
                            f"AI再抽出却下: {file.file_name}[{idx}] "
                            f"(primary={primary_validation.status}, retry={rv.status})",
                            extra={"step": "ai_retry_reject", "file_id": file.file_id},
                        )

            # 最終判定: それでも NG なら manual_entry
            if cur_validation.should_manual_entry:
                try:
                    self._write_amount_invalid_as_manual(
                        file,
                        cur_item,
                        cur_corrected,
                        cur_validation,
                        idx,
                        row,
                        rid,
                        cb,
                        ocr,
                        now,
                        today,
                        primary_validation=primary_validation,
                        retry_attempted=retry_attempted,
                        retry_validation=retry_validation,
                        adopted_engine=adopted_engine,
                        duplicate_note=duplicate_note,
                    )
                    result.manual_entry += 1
                    booked_indices.append(idx)
                except RunLockLostError:
                    raise
                except Exception as e:
                    logger.error(
                        f"金額検証NG行作成失敗: {file.file_name}[{idx}]: {e}",
                        extra={"step": "item_error_amount"},
                    )
                    cb.update_reservation_status(rid, ProcessStatus.ERROR.value)
                    result.errors += 1
                continue

            try:
                is_low = self._write_item(
                    file,
                    cur_item,
                    cur_corrected,
                    idx,
                    row,
                    rid,
                    cb,
                    ocr,
                    now,
                    today,
                    validation=cur_validation,
                    primary_validation=primary_validation,
                    retry_attempted=retry_attempted,
                    retry_validation=retry_validation,
                    adopted_engine=adopted_engine,
                    extraction_memo=extraction_memo,
                    duplicate_note=duplicate_note,
                )
                if is_low:
                    result.low_confidence += 1
                else:
                    result.success += 1
                booked_indices.append(idx)
            except RunLockLostError:
                raise
            except Exception as e:
                logger.error(
                    f"明細失敗: {file.file_name}[{idx}]: {e}", extra={"step": "item_error"}
                )
                try:
                    message = f"明細[{idx}]失敗: {e}"
                    if duplicate_note:
                        message = f"{message}／{duplicate_note}"
                    cb.write_manual_entry_row(
                        row,
                        file.drive_link,
                        cur_corrected.date or today,
                        message,
                    )
                    cb.update_reservation_status(rid, ProcessStatus.MANUAL_ENTRY.value)
                    result.manual_entry += 1
                    booked_indices.append(idx)
                except RunLockLostError:
                    raise
                except Exception:
                    cb.update_reservation_status(rid, ProcessStatus.ERROR.value)
                    result.errors += 1

        self._remember_booked(known, file, details_by_index, booked_indices)

        # 全明細が成功（success/low_confidence）で、manual_entry/error が1件もなければ
        # 元ファイル名に 【済】 を付与する
        fully_successful = (
            (result.success + result.low_confidence) > 0
            and result.manual_entry == 0
            and result.errors == 0
        )
        # 全部が重複で記録が 1 件でも書けなければ、説明欄に 1 行も足さない（§12.3）
        sources = {} if items and len(cross_file) == len(items) and failed else recorded
        self._write_duplicate_descriptions(file, sources)
        if len(cross_file) == len(items) and len(recorded) == len(cross_file) and items:
            self._rename_as_duplicate(file)
        elif fully_successful and not self._config.dry_run:
            self._ensure_lock_valid()
            try:
                self._drive.rename_file_as_done(file)
            except RunLockLostError:
                raise
            except Exception as e:
                logger.error(
                    f"【済】付与失敗: {file.file_name}: {e}",
                    extra={"step": "rename_failed", "file_id": file.file_id},
                )

        return result

    def _rename_as_duplicate(self, file: DriveFile) -> None:
        if self._config.dry_run:
            return
        self._ensure_lock_valid()
        try:
            self._drive.rename_file_as_duplicate(file)
        except RunLockLostError:
            raise
        except Exception as e:
            logger.error(
                f"【重複】付与失敗: {file.file_name}: {e}",
                extra={"step": "rename_duplicate_failed", "file_id": file.file_id},
            )

    # ── 1ファイルの処理（両読み） ──────────────────────────
    def _process_file_dual(
        self,
        file: DriveFile,
        cb: CashbookClient,
        processed_keys: set[str],
        today: str,
        now: str,
        *,
        known_receipts: list[ReceiptSource] | None = None,
    ) -> CustomerResult:
        result = CustomerResult()
        known = known_receipts if known_receipts is not None else []

        # ファイル単位スキップ
        if f"{file.file_id}:-1" in processed_keys:
            result.skipped = 1
            return result

        # 画像からに使えない MIME は、ダウンロードの前に今までの流れへ回す
        if file.mime_type not in RETRY_SUPPORTED_MIMES:
            return self._process_file_text_first(
                file, cb, processed_keys, today, now, known_receipts=known
            )

        # 前の回の印は、読みの前に数えても値は同じ（processed_keys は変わらない）
        has_marks = _has_numbered_marks(file.file_id, processed_keys)
        reading = read_file_dual(file, self._own_read_resources(), has_marks=has_marks)
        return self._book_file_dual(
            file,
            reading,
            cb,
            processed_keys,
            today,
            now,
            known=known,
            has_marks=has_marks,
            wait_ms=0,
        )

    def _own_read_resources(self) -> ReadResources:
        """主スレッドの実体から、読みの口をその場で作る（§5.2）。"""
        return ReadResources(self._drive, self._ocr, self._ai, self._second_ai)

    def _book_file_dual(
        self,
        file: DriveFile,
        reading: FileReading,
        cb: CashbookClient,
        processed_keys: set[str],
        today: str,
        now: str,
        *,
        known: list[ReceiptSource],
        has_marks: bool,
        wait_ms: int,
    ) -> CustomerResult:
        """読みの結果から書き終えるまでの所要を測り、file_timing を 1 行出す（§8）。

        中身は今までどおり `_book_file_dual_body`。例外はそのまま上げる
        （例外のときの所要の行は出さない。§8 で任意）。
        """
        started = time.monotonic()
        result = self._book_file_dual_body(
            file,
            reading,
            cb,
            processed_keys,
            today,
            now,
            known=known,
            has_marks=has_marks,
            wait_ms=wait_ms,
        )
        write_ms = max(0, int((time.monotonic() - started) * 1000))
        timings = reading.timings_ms or {}
        self._customer_file_timings.append((int(timings.get("total", 0)), write_ms))
        logger.info(
            _file_timing_line(
                reading.file.file_name,
                timings,
                wait_ms,
                write_ms,
                reading.rate_retries,
            ),
            extra={"step": "file_timing"},
        )
        return result

    def _book_file_dual_body(
        self,
        file: DriveFile,
        reading: FileReading,
        cb: CashbookClient,
        processed_keys: set[str],
        today: str,
        now: str,
        *,
        known: list[ReceiptSource],
        has_marks: bool,
        wait_ms: int,
    ) -> CustomerResult:
        """読みの結果から、判定・重複・予約・書き・rename を行う（主スレッドだけ）。

        `wait_ms` は §8 の所要ログで使う（並行 1 本では 0）。
        """
        result = CustomerResult()
        # 書き込み・判断は、ダウンロードした実体（読みの係が返したもの）で今までどおり行う。
        file = reading.file

        # ダウンロード失敗 → 今と同じ文の要手入力
        if reading.download_error is not None:
            self._manual_entry(file, cb, f"DL失敗: {reading.download_error}", today, now)
            result.manual_entry = 1
            return result

        # どちらも空 → 今の「抽出失敗」と同じ要確認の行を 1 行
        if not reading.image_items and not reading.text_items:
            reason_label = "※OCR/抽出要確認" if not reading.ocr_ok else "※AI抽出要確認"
            self._manual_entry(
                file,
                cb,
                f"AI抽出失敗（両読み）: 画像={reading.image_error or 'none'}, "
                f"文字={reading.text_error or 'none'}",
                today,
                now,
                short_label=reason_label,
            )
            result.manual_entry = 1
            return result

        # 画像からが空で文字からがある → 文字からの明細を全部要確認
        d0 = reading.d0
        items: list[ReceiptItem]
        decisions: list[ItemDecision]
        if not reading.image_items:
            items = reading.text_items
            decisions = [
                ItemDecision(False, LABEL_READ, "画像からの読みが無い", None) for _ in items
            ]
        else:
            items = reading.image_items
            decisions = d0 if d0 is not None else []

        # 未処理明細（番号は使う明細の並び順）
        pending = [i for i in range(len(items)) if f"{file.file_id}:{i}" not in processed_keys]

        # もう 1 人（形 B）。§5.1 の 5 つの条件を満たすファイルだけ、1 回だけ呼ぶ。
        # D0 を作った後、行の予約と重複の記録より前に呼ぶ（§5.2）。
        second_called = reading.second_called
        second_items: list[ReceiptItem] = []
        second_error: str | None = None
        second_decisions: list[ItemDecision] = []
        second_matched: set[int] = set()
        if second_called:
            second_items = reading.second_items
            second_error = reading.second_error
            # もう 1 人も、必ず本物の OCR の文字で桁の検査に掛ける（N4）。
            second_decisions = reconcile(reading.image_items, second_items, reading.ocr_text)
            decisions, second_matched = merge_second_reader(d0, second_decisions)
            self._second_reader_called_files += 1
            self._second_reader_matched_items += len(second_matched)
            logger.info(
                f"もう1人で読みました: {file.file_name} "
                f"型={self._config.ai.second_reader_model or ''} "
                f"明細={len(second_items)} 失敗={second_error or 'none'} "
                f"もう1人で一致={len(second_matched)}",
                extra={"step": "second_reader", "file_id": file.file_id},
            )

        corrected = [self._corrector.apply(it) for it in items]
        # 金額検証（記録用。合ったかどうかの判断には使わない）
        validations = [validate_amount(it.amount, reading.ocr_text) for it in items]
        summary = readings_text(
            reading.image_items, reading.text_items, second_items if second_called else None
        )
        fallback_items = reading.text_items if reading.image_items else []
        details_by_index = self._details_for_items(items, fallback_items, decisions)
        same_file_duplicates = same_file_duplicate_indices(items)

        # 読み直し: このファイルの番号 0 以上の印が 1 つでもあれば、
        # まだ印の無い明細は合っていても自動にしない（二重の転記を避ける。監査 H1）
        if has_marks:
            reread = ItemDecision(False, LABEL_REREAD, "前の回と明細の数か並びが変わった疑い", None)
            decisions = [reread if i in pending else d for i, d in enumerate(decisions)]

        if self._config.dry_run:
            # validate / dry_run: 書き込みは一切せず、判定のみで結果を集計する。
            # 前の回の印があるファイルでは、別のファイルとの重複で外さない（§11.3）。
            reread_cross = (
                self._cross_file_duplicates(file, details_by_index, list(range(len(items))), known)
                if has_marks
                else {}
            )
            cross_file = (
                {}
                if has_marks
                else self._cross_file_duplicates(
                    file, details_by_index, list(range(len(items))), known
                )
            )
            self._log_duplicate_decisions(file, same_file_duplicates, cross_file or reread_cross)
            planned_success = 0
            planned_low = 0
            planned_manual = 0
            for i in range(len(items)):
                if i in cross_file:
                    continue
                if not decisions[i].matched:
                    planned_manual += 1
                elif corrected[i].needs_review:
                    planned_low += 1
                else:
                    planned_success += 1
            result.success = planned_success
            result.low_confidence = planned_low
            result.manual_entry = planned_manual
            result.skipped = len(cross_file)
            self._remember_booked(
                known,
                file,
                details_by_index,
                [i for i in range(len(items)) if i not in cross_file],
            )
            logger.info(
                f"VALIDATE: {file.file_name} → "
                f"success予定={planned_success}, "
                f"low_conf予定={planned_low}, "
                f"manual予定={planned_manual}, "
                f"重複予定={len(cross_file)} "
                f"(total {len(items)} 明細, 両読み: {summary})",
                extra={"step": "validate_file", "file_id": file.file_id},
            )
            return result

        # 未処理明細の数から、処理済みの数を残す。重複は予約しない。
        # 前の回の印があるファイルでは、別のファイルとの重複で外さない（§11.3）。
        reread_cross = self._cross_file_duplicates(file, details_by_index, pending, known)
        if has_marks:
            cross_file: dict[int, ReceiptSource] = {}
        else:
            cross_file = reread_cross
            reread_cross = {}
        bookable = [i for i in pending if i not in cross_file]
        result.skipped = (len(items) - len(pending)) + len(cross_file)
        self._log_duplicate_decisions(file, same_file_duplicates, cross_file or reread_cross)

        recorded: dict[int, ReceiptSource] = {}
        failed = 0
        if cross_file:
            recorded, failed = self._append_duplicate_records(
                file, cb, details_by_index, cross_file, now
            )
            result.errors += failed

        if not bookable:
            if cross_file:
                # 全部が重複で記録が 1 件でも書けなければ、説明欄に 1 行も足さない（§12.3）
                sources = {} if len(cross_file) == len(items) and failed else recorded
                self._write_duplicate_descriptions(file, sources)
                if len(cross_file) == len(items) and len(recorded) == len(cross_file):
                    self._rename_as_duplicate(file)
            return result

        # 行予約（予約する行の数 = 記帳する明細の数）。L〜P は予約と同じ 1 回の追記で書く。
        reservations = cb.reserve_rows(
            count=len(bookable),
            file_id=file.file_id,
            file_name=file.file_name,
            receipt_indices=bookable,
            details=details_by_index,
        )

        # M 列に書く金額は 1 対 1 で 1 回だけ決める（仕様 review_amount §10.1）。
        # 前の回の印があるファイルでは書かない（W4）。
        review_amounts: dict[int, int] = {}
        if not has_marks and d0 is not None:
            eligible = [
                i
                for i in bookable
                if not decisions[i].matched
                and decisions[i].label not in (LABEL_REREAD, LABEL_COUNT)
            ]
            review_amounts = assign_review_amounts(
                reading.image_items,
                reading.text_items,
                second_items if second_called else [],
                d0,
                second_decisions if second_called else None,
                reading.ocr_text,
                eligible,
            )

        booked_indices: list[int] = []
        for (row, rid), idx in zip(reservations, bookable):
            decision = decisions[idx]
            note_parts: list[str] = []
            if idx in same_file_duplicates:
                note_parts.append(SAME_FILE_DUPLICATE_NOTE)
            cross_source = reread_cross.get(idx)
            if cross_source is not None:
                note_parts.append(cross_file_duplicate_note(cross_source))
            duplicate_note = "／".join(note_parts) if note_parts else None

            if decision.matched:
                if idx in second_matched:
                    extraction_memo = (
                        f"両読み=一致（もう1人: {self._config.ai.second_reader_model or ''}）"
                        f" | {summary}"
                    )
                else:
                    extraction_memo = f"両読み=一致 | {summary}"
                try:
                    is_low = self._write_item(
                        file,
                        items[idx],
                        corrected[idx],
                        idx,
                        row,
                        rid,
                        cb,
                        reading.ocr,
                        now,
                        today,
                        validation=validations[idx],
                        extraction_memo=extraction_memo,
                        duplicate_note=duplicate_note,
                    )
                    if is_low:
                        result.low_confidence += 1
                    else:
                        result.success += 1
                    booked_indices.append(idx)
                except RunLockLostError:
                    raise
                except Exception as e:
                    logger.error(
                        f"明細失敗: {file.file_name}[{idx}]: {e}",
                        extra={"step": "item_error"},
                    )
                    try:
                        message = f"明細[{idx}]失敗: {e}"
                        if duplicate_note:
                            message = f"{message}／{duplicate_note}"
                        cb.write_manual_entry_row(
                            row,
                            file.drive_link,
                            corrected[idx].date or today,
                            message,
                        )
                        cb.update_reservation_status(rid, ProcessStatus.MANUAL_ENTRY.value)
                        result.manual_entry += 1
                        booked_indices.append(idx)
                    except RunLockLostError:
                        raise
                    except Exception:
                        cb.update_reservation_status(rid, ProcessStatus.ERROR.value)
                        result.errors += 1
                continue

            try:
                second_reason = None
                dx_decision = None
                if second_called:
                    dx_decision = second_decisions[idx] if idx < len(second_decisions) else None
                    second_reason = second_reader_reason(
                        second_items,
                        len(reading.image_items),
                        dx_decision,
                        second_error,
                    )
                # 読み手の間で金額が合った要確認の行だけ、M 列に主の画像からの金額を書く
                # （仕様 review_amount §4・§10.1）。1 対 1 の判定は予約の後に 1 回だけ行う。
                amount = review_amounts.get(idx)
                self._write_dual_review(
                    file,
                    items[idx],
                    corrected[idx],
                    decision,
                    idx,
                    row,
                    rid,
                    cb,
                    reading.ocr,
                    now,
                    today,
                    summary,
                    duplicate_note=duplicate_note,
                    second_reason=second_reason,
                    amount=amount,
                )
                result.manual_entry += 1
                booked_indices.append(idx)
            except RunLockLostError:
                raise
            except Exception as e:
                logger.error(
                    f"両読み要確認行作成失敗: {file.file_name}[{idx}]: {e}",
                    extra={"step": "item_error_dual"},
                )
                cb.update_reservation_status(rid, ProcessStatus.ERROR.value)
                result.errors += 1

        self._remember_booked(known, file, details_by_index, booked_indices)

        # 全明細が成功（success/low_confidence）で、manual_entry/error が1件もなければ
        # 元ファイル名に 【済】 を付与する
        fully_successful = (
            (result.success + result.low_confidence) > 0
            and result.manual_entry == 0
            and result.errors == 0
        )
        # 全部が重複で記録が 1 件でも書けなければ、説明欄に 1 行も足さない（§12.3）
        sources = {} if items and len(cross_file) == len(items) and failed else recorded
        self._write_duplicate_descriptions(file, sources)
        if len(cross_file) == len(items) and len(recorded) == len(cross_file) and items:
            self._rename_as_duplicate(file)
        elif fully_successful and not self._config.dry_run:
            self._ensure_lock_valid()
            try:
                self._drive.rename_file_as_done(file)
            except RunLockLostError:
                raise
            except Exception as e:
                logger.error(
                    f"【済】付与失敗: {file.file_name}: {e}",
                    extra={"step": "rename_failed", "file_id": file.file_id},
                )

        return result

    # ── まとめ書きの計画と組の書き込み（仕様 speed phase 2 §7） ──────
    def _plan_file_dual(
        self,
        file: DriveFile,
        reading: FileReading,
        cb: CashbookClient,
        processed_keys: set[str],
        today: str,
        now: str,
        *,
        known: list[ReceiptSource],
        has_marks: bool,
        wait_ms: int,
    ) -> FilePlan:
        """読みの結果から、書く中身を全部決める。Sheets・Drive には 1 回も書かない。"""
        started = time.monotonic()
        file = reading.file
        plan = FilePlan(file=file, reading=reading, has_marks=has_marks, wait_ms=wait_ms)

        # ダウンロード失敗 → 今と同じ文の要手入力
        if reading.download_error is not None:
            msg = f"DL失敗: {reading.download_error}"
            self._log_manual_entry(file, msg, None)
            plan.rows.append(
                PlannedRow(
                    receipt_index=-1,
                    write=RowWrite(
                        kind="manual",
                        file_link=file.drive_link,
                        date_hint=today,
                        error_hint=f"{file.file_name}: {msg}",
                        short_label=None,
                    ),
                    ai_log=None,
                    final_status=ProcessStatus.MANUAL_ENTRY.value,
                    details=ReceiptDetails(),
                )
            )
            plan.plan_ms = max(0, int((time.monotonic() - started) * 1000))
            return plan

        # どちらも空 → 今の「抽出失敗」と同じ要確認の行を 1 行
        if not reading.image_items and not reading.text_items:
            reason_label = "※OCR/抽出要確認" if not reading.ocr_ok else "※AI抽出要確認"
            msg = (
                f"AI抽出失敗（両読み）: 画像={reading.image_error or 'none'}, "
                f"文字={reading.text_error or 'none'}"
            )
            self._log_manual_entry(file, msg, reason_label)
            plan.rows.append(
                PlannedRow(
                    receipt_index=-1,
                    write=RowWrite(
                        kind="manual",
                        file_link=file.drive_link,
                        date_hint=today,
                        error_hint=f"{file.file_name}: {msg}",
                        short_label=reason_label,
                    ),
                    ai_log=None,
                    final_status=ProcessStatus.MANUAL_ENTRY.value,
                    details=ReceiptDetails(),
                )
            )
            plan.plan_ms = max(0, int((time.monotonic() - started) * 1000))
            return plan

        # 画像からが空で文字からがある → 文字からの明細を全部要確認
        d0 = reading.d0
        items: list[ReceiptItem]
        decisions: list[ItemDecision]
        if not reading.image_items:
            items = reading.text_items
            decisions = [
                ItemDecision(False, LABEL_READ, "画像からの読みが無い", None) for _ in items
            ]
        else:
            items = reading.image_items
            decisions = d0 if d0 is not None else []

        # 未処理明細（番号は使う明細の並び順）
        pending = [i for i in range(len(items)) if f"{file.file_id}:{i}" not in processed_keys]

        # もう 1 人（形 B）。今と同じ条件・同じログ（§5.1・§5.2）。
        second_called = reading.second_called
        second_items: list[ReceiptItem] = []
        second_error: str | None = None
        second_decisions: list[ItemDecision] = []
        second_matched: set[int] = set()
        if second_called:
            second_items = reading.second_items
            second_error = reading.second_error
            second_decisions = reconcile(reading.image_items, second_items, reading.ocr_text)
            decisions, second_matched = merge_second_reader(d0, second_decisions)
            self._second_reader_called_files += 1
            self._second_reader_matched_items += len(second_matched)
            logger.info(
                f"もう1人で読みました: {file.file_name} "
                f"型={self._config.ai.second_reader_model or ''} "
                f"明細={len(second_items)} 失敗={second_error or 'none'} "
                f"もう1人で一致={len(second_matched)}",
                extra={"step": "second_reader", "file_id": file.file_id},
            )

        corrected = [self._corrector.apply(it) for it in items]
        # 金額検証（記録用。合ったかどうかの判断には使わない）
        validations = [validate_amount(it.amount, reading.ocr_text) for it in items]
        summary = readings_text(
            reading.image_items, reading.text_items, second_items if second_called else None
        )
        fallback_items = reading.text_items if reading.image_items else []
        details_by_index = self._details_for_items(items, fallback_items, decisions)
        same_file_duplicates = same_file_duplicate_indices(items)

        # 読み直し: 前の回の印があるファイルは、まだ印の無い明細を自動にしない。
        if has_marks:
            reread = ItemDecision(False, LABEL_REREAD, "前の回と明細の数か並びが変わった疑い", None)
            decisions = [reread if i in pending else d for i, d in enumerate(decisions)]

        # 未処理明細の数から、処理済みの数を残す。重複は予約しない。
        # 前の回の印があるファイルでは、別のファイルとの重複で外さない（§11.3）。
        reread_cross = self._cross_file_duplicates(file, details_by_index, pending, known)
        if has_marks:
            cross_file: dict[int, ReceiptSource] = {}
        else:
            cross_file = reread_cross
            reread_cross = {}
        bookable = [i for i in pending if i not in cross_file]
        plan.skipped = (len(items) - len(pending)) + len(cross_file)
        plan.item_count = len(items)
        plan.cross_file = cross_file
        self._log_duplicate_decisions(file, same_file_duplicates, cross_file or reread_cross)

        # 重複の記録は、今の `_append_duplicate_records` と同じ record を作る（追記はしない）。
        for index, source in sorted(cross_file.items()):
            plan.duplicate_records.append(
                ProcessRecord(
                    file_id=file.file_id,
                    file_name=file.file_name,
                    receipt_index=index,
                    mime_type=file.mime_type,
                    processed_at=now,
                    status=ProcessStatus.DUPLICATE.value,
                    source_folder_id=file.folder_id,
                    details=details_by_index[index],
                    duplicate_of=source.key,
                )
            )

        # M 列に書く金額は 1 対 1 で 1 回だけ決める。行番号に依らないので予約の前に作る。
        review_amounts: dict[int, int] = {}
        if bookable and not has_marks and d0 is not None:
            eligible = [
                i
                for i in bookable
                if not decisions[i].matched
                and decisions[i].label not in (LABEL_REREAD, LABEL_COUNT)
            ]
            review_amounts = assign_review_amounts(
                reading.image_items,
                reading.text_items,
                second_items if second_called else [],
                d0,
                second_decisions if second_called else None,
                reading.ocr_text,
                eligible,
            )

        for idx in bookable:
            decision = decisions[idx]
            note_parts: list[str] = []
            if idx in same_file_duplicates:
                note_parts.append(SAME_FILE_DUPLICATE_NOTE)
            cross_source = reread_cross.get(idx)
            if cross_source is not None:
                note_parts.append(cross_file_duplicate_note(cross_source))
            duplicate_note = "／".join(note_parts) if note_parts else None

            if decision.matched:
                if idx in second_matched:
                    extraction_memo = (
                        f"両読み=一致（もう1人: {self._config.ai.second_reader_model or ''}）"
                        f" | {summary}"
                    )
                else:
                    extraction_memo = f"両読み=一致 | {summary}"
                memo = self._item_memo(
                    corrected[idx],
                    validation=validations[idx],
                    extraction_memo=extraction_memo,
                )
                plan.rows.append(
                    PlannedRow(
                        receipt_index=idx,
                        write=RowWrite(
                            kind="item",
                            item=corrected[idx],
                            file_link=file.drive_link,
                            error_detail=duplicate_note,
                        ),
                        ai_log=self._ai_log_record(
                            file,
                            items[idx],
                            corrected[idx],
                            idx,
                            reading.ocr,
                            now,
                            needs_review=corrected[idx].needs_review,
                            memo=memo,
                        ),
                        final_status=(
                            ProcessStatus.LOW_CONFIDENCE
                            if corrected[idx].needs_review
                            else ProcessStatus.SUCCESS
                        ).value,
                        details=details_by_index[idx],
                    )
                )
                continue

            second_reason = None
            if second_called:
                dx_decision = second_decisions[idx] if idx < len(second_decisions) else None
                second_reason = second_reader_reason(
                    second_items,
                    len(reading.image_items),
                    dx_decision,
                    second_error,
                )
            # 読み手の間で金額が合った要確認の行だけ、M 列に主の画像からの金額を書く。
            amount = review_amounts.get(idx)
            error_msg = self._dual_review_error_msg(
                decision,
                summary,
                second_reason=second_reason,
                amount=amount,
                duplicate_note=duplicate_note,
            )
            self._log_dual_review(file, idx, error_msg)
            plan.rows.append(
                PlannedRow(
                    receipt_index=idx,
                    write=RowWrite(
                        kind="manual",
                        file_link=file.drive_link,
                        date_hint=corrected[idx].date or today,
                        error_hint=error_msg,
                        corrected=corrected[idx],
                        short_label=LABEL_DATE if amount is not None else decision.label,
                        amount=amount,
                    ),
                    ai_log=self._ai_log_record(
                        file,
                        items[idx],
                        corrected[idx],
                        idx,
                        reading.ocr,
                        now,
                        needs_review=True,
                        memo=error_msg,
                    ),
                    final_status=ProcessStatus.MANUAL_ENTRY.value,
                    details=details_by_index[idx],
                )
            )

        self._remember_booked(known, file, details_by_index, bookable)
        plan.plan_ms = max(0, int((time.monotonic() - started) * 1000))
        return plan

    def _commit_group(self, plans: list[FilePlan], cb: CashbookClient) -> CustomerResult:
        """たまった計画を 1 組として書く。戻り値は組の合計。"""
        result = CustomerResult()
        if not plans:
            return result
        started = time.monotonic()

        # 2. 計画の順に、重複の記録 → そのファイルの予約の行。
        entries: list[RowRequest | ProcessRecord] = []
        for plan in plans:
            entries.extend(plan.duplicate_records)
            for row in plan.rows:
                entries.append(
                    RowRequest(
                        file_id=plan.file.file_id,
                        file_name=plan.file.file_name,
                        receipt_index=row.receipt_index,
                        details=row.details,
                    )
                )

        # 3. 予約（重複の記録も同じ 1 回の追記）。例外はそのまま上げる（W5）。
        reservations: list[tuple[int, str]] = []
        if entries:
            reservations = cb.reserve_rows_group(entries)

        rows = [row for plan in plans for row in plan.rows]

        # 4. 数式の写し。例外はそのまま（W5）。
        cb.copy_formulas_to_rows([row for row, _ in reservations])

        # 5. 行の値と `written`。例外はそのまま（W5）。
        cb.write_rows_and_mark_written(
            [(reservations[i][0], reservations[i][1], rows[i].write) for i in range(len(rows))]
        )

        # 6. AI 詳細ログ。失敗しても外へ出さない（W6）。
        ai_logs = [row.ai_log for plan in plans for row in plan.rows if row.ai_log is not None]
        try:
            cb.append_ai_logs(ai_logs)
        except RunLockLostError:
            raise
        except Exception as e:
            logger.error(
                f"AI詳細ログの追記に失敗（まとめ）: 明細={len(ai_logs)} {type(e).__name__}",
                extra={"step": "group_ai_log_error"},
            )

        # 7. 完了の状態。失敗しても外へ出さない（W6）。
        statuses = [(reservations[i][1], rows[i].final_status) for i in range(len(rows))]
        try:
            cb.update_reservation_statuses(statuses)
        except RunLockLostError:
            raise
        except Exception as e:
            logger.error(
                f"完了の状態にできない（まとめ）: 明細={len(statuses)} {type(e).__name__}",
                extra={"step": "group_final_status_error"},
            )

        commit_ms = max(0, int((time.monotonic() - started) * 1000))

        # 8. ファイルごとの後始末（今の `_book_file_dual_body` の終わりと同じ条件）。
        for plan in plans:
            result.skipped += plan.skipped
            success = 0
            low_confidence = 0
            manual_entry = 0
            for row in plan.rows:
                if row.final_status == ProcessStatus.SUCCESS.value:
                    success += 1
                elif row.final_status == ProcessStatus.LOW_CONFIDENCE.value:
                    low_confidence += 1
                elif row.final_status == ProcessStatus.MANUAL_ENTRY.value:
                    manual_entry += 1
            result.success += success
            result.low_confidence += low_confidence
            result.manual_entry += manual_entry

            self._write_duplicate_descriptions(plan.file, plan.cross_file)
            if plan.item_count > 0 and len(plan.cross_file) == plan.item_count:
                self._rename_as_duplicate(plan.file)
            elif (success + low_confidence) > 0 and manual_entry == 0:
                self._ensure_lock_valid()
                try:
                    self._drive.rename_file_as_done(plan.file)
                except RunLockLostError:
                    raise
                except Exception as e:
                    logger.error(
                        f"【済】付与失敗: {plan.file.file_name}: {e}",
                        extra={"step": "rename_failed", "file_id": plan.file.file_id},
                    )

            timings = plan.reading.timings_ms or {}
            self._customer_file_timings.append((int(timings.get("total", 0)), plan.plan_ms))
            logger.info(
                _file_timing_line(
                    plan.file.file_name,
                    timings,
                    plan.wait_ms,
                    plan.plan_ms,
                    plan.reading.rate_retries,
                ),
                extra={"step": "file_timing"},
            )

        # 9. 組の所要（2〜7）。
        self._customer_group_write_ms += commit_ms
        logger.info(
            f"所要（まとめ）: ファイル={len(plans)} 明細={len(rows)} 書き={commit_ms}ms",
            extra={"step": "group_timing"},
        )
        return result

    # ── 共通の文と行（まとめの道と今の道で同じにする） ─────────────
    def _item_memo(
        self,
        corrected: CorrectedItem,
        *,
        validation: AmountValidation | None,
        primary_validation: AmountValidation | None = None,
        retry_attempted: bool = False,
        retry_validation: AmountValidation | None = None,
        adopted_engine: str = "primary",
        extraction_memo: str | None = None,
    ) -> str:
        """`_write_item` が AI 詳細ログに書くメモ。"""
        memo = corrected.memo or ""
        retry_memo = self._format_retry_memo(
            primary=primary_validation or validation,
            retry_attempted=retry_attempted,
            retry=retry_validation,
            adopted=adopted_engine,
        )
        memo = f"{memo} | {retry_memo}" if memo else retry_memo
        if extraction_memo:
            memo = f"{extraction_memo} | {memo}" if memo else extraction_memo
        if validation and validation.matched_candidates:
            v_memo = f"金額候補: {validation.matched_candidates} (status={validation.status})"
            memo = f"{memo} | {v_memo}" if memo else v_memo
        return memo

    def _ai_log_record(
        self,
        file: DriveFile,
        item: ReceiptItem,
        corrected: CorrectedItem,
        idx: int,
        ocr: OcrResult,
        now: str,
        *,
        needs_review: bool,
        memo: str,
    ) -> AiLogRecord:
        """AI 詳細ログの 1 行（今の書き方と同じ欄・同じ値）。"""
        return AiLogRecord(
            timestamp=now,
            file_id=file.file_id,
            file_name=file.file_name,
            receipt_index=idx,
            ocr_engine=ocr.engine,
            ocr_confidence=ocr.confidence,
            date=item.date or "",
            amount=str(item.amount) if item.amount else "",
            vendor=item.vendor or "",
            description=item.description or "",
            account=item.account or "",
            tax_category=item.tax_category or "",
            corrected_account=corrected.account or "",
            corrected_tax_category=corrected.tax_category or "",
            corrections_applied=", ".join(corrected.corrections_applied),
            needs_review=needs_review,
            memo=memo,
        )

    def _dual_review_error_msg(
        self,
        decision: ItemDecision,
        summary: str,
        *,
        second_reason: str | None = None,
        amount: int | None = None,
        duplicate_note: str | None = None,
    ) -> str:
        """`_write_dual_review` が O 列と AI 詳細ログに書く文。"""
        if second_reason is None:
            error_msg = f"両読み要確認（{decision.reason}）: {summary}"
        else:
            error_msg = f"両読み要確認（{decision.reason}／もう1人: {second_reason}）: {summary}"
        if amount is not None:
            error_msg = f"{error_msg}／{REVIEW_AMOUNT_NOTE}"
        if duplicate_note:
            error_msg = f"{error_msg}／{duplicate_note}"
        return error_msg

    def _log_dual_review(self, file: DriveFile, idx: int, error_msg: str) -> None:
        logger.warning(
            f"両読み要確認 → manual_entry: {file.file_name}[{idx}]: {error_msg}",
            extra={"step": "dual_review", "file_id": file.file_id},
        )

    def _log_manual_entry(self, file: DriveFile, msg: str, short_label: str | None) -> None:
        logger.warning(
            f"要手入力: {file.file_name}: {msg} (label={short_label or '※要手入力'})",
            extra={"step": "manual_entry"},
        )

    # ── 両読みで合わなかった明細を manual_entry として書き込む ─────
    def _write_dual_review(
        self,
        file: DriveFile,
        item: ReceiptItem,
        corrected: CorrectedItem,
        decision: ItemDecision,
        idx: int,
        row: int,
        rid: str,
        cb: CashbookClient,
        ocr: OcrResult,
        now: str,
        today: str,
        summary: str,
        *,
        duplicate_note: str | None = None,
        second_reason: str | None = None,
        amount: int | None = None,
    ) -> None:
        """画像からの明細を、両方の読みを残して manual_entry 行にする。

        `amount` は、読み手の間で金額が合った明細だけ主の画像からの金額（仕様 §4）。
        渡したときだけ M 列に書き、K 列のラベルを `※日付要確認` にし、O 列と
        AI 詳細ログに一言足す（§5）。None のときの文と要求は今までと変わらない。
        """
        error_msg = self._dual_review_error_msg(
            decision,
            summary,
            second_reason=second_reason,
            amount=amount,
            duplicate_note=duplicate_note,
        )
        self._log_dual_review(file, idx, error_msg)
        cb.copy_formulas_to_row(row)
        row_args: dict[str, object] = {}
        if amount is not None:
            row_args["amount"] = amount
        cb.write_manual_entry_row(
            row,
            file.drive_link,
            corrected.date or today,
            error_msg,
            corrected=corrected,
            short_label=LABEL_DATE if amount is not None else decision.label,
            **row_args,
        )
        # 行を書いた後の失敗で状態を error にすると、次の実行で同じ明細が
        # もう一度書かれる（仕様 §10.2）。行を書けたら例外を外へ出さず、
        # 状態を manual_entry にできなければそのときの状態のままにする。
        try:
            cb.update_reservation_status(rid, ProcessStatus.WRITTEN.value)

            cb.append_ai_log(
                self._ai_log_record(
                    file,
                    item,
                    corrected,
                    idx,
                    ocr,
                    now,
                    needs_review=True,
                    memo=error_msg,
                )
            )
            cb.update_reservation_status(rid, ProcessStatus.MANUAL_ENTRY.value)
        except RunLockLostError:
            raise
        except Exception as e:
            logger.error(
                f"両読み要確認の行の後の処理に失敗: {file.file_name}[{idx}]: {type(e).__name__}",
                extra={"step": "dual_review_after_write_error", "file_id": file.file_id},
            )
            try:
                cb.update_reservation_status(rid, ProcessStatus.MANUAL_ENTRY.value)
            except RunLockLostError:
                raise
            except Exception as e2:
                logger.error(
                    f"両読み要確認の行の状態を manual_entry にできない: "
                    f"{file.file_name}[{idx}]: {type(e2).__name__}",
                    extra={"step": "dual_review_status_error", "file_id": file.file_id},
                )

    @staticmethod
    def _select_retry_item(
        retry_items: list[ReceiptItem],
        idx: int,
        original_count: int,
    ) -> ReceiptItem | None:
        """再抽出結果から idx 番目に対応する明細を選ぶ。
        - retry_items 件数 == 元 items 件数 → retry_items[idx]
        - 1:1 マッピング不能でも 1件 vs 1件なら retry_items[0]
        - それ以外（明細件数が変わった等）はマッピング不能で None
        """
        if not retry_items:
            return None
        if len(retry_items) == original_count and idx < len(retry_items):
            return retry_items[idx]
        if len(retry_items) == 1 and original_count == 1:
            return retry_items[0]
        return None

    @staticmethod
    def _format_extraction_memo(
        *,
        first_error: str | None,
        first_count: int,
        retry_attempted: bool,
        retry_error: str | None,
        retry_count: int,
        adopted: str,
    ) -> str:
        """AI抽出 retry の経路を構造化文字列化する。
        例:
        `extraction=retry_used:zero_items→3items | adopted=retry`
        `extraction=primary_only:3items`
        `extraction=retry_failed:parse_error→0items | adopted=primary`
        """
        if not retry_attempted:
            return f"extraction=primary_only:{first_count}items (error={first_error or 'none'})"
        suffix = "retry_used" if adopted == "retry" else "retry_failed"
        return (
            f"extraction={suffix}:"
            f"{first_error or 'none'}→"
            f"{retry_count}items "
            f"(retry_error={retry_error or 'none'}, adopted={adopted})"
        )

    @staticmethod
    def _extraction_failure_label(first_error: str | None, retry_attempted: bool) -> str:
        """抽出失敗 manual_entry に付ける短文ラベル。
        - retry を試みた → `※AI抽出要確認`
        - そもそも OCR が空など → `※OCR/抽出要確認`
        - その他 → `※抽出失敗要確認`
        """
        if first_error == "ocr_empty":
            return "※OCR/抽出要確認"
        if retry_attempted:
            return "※AI抽出要確認"
        return "※抽出失敗要確認"

    @staticmethod
    def _format_retry_memo(
        primary: AmountValidation | None,
        retry_attempted: bool,
        retry: AmountValidation | None,
        adopted: str,
    ) -> str:
        """AI詳細ログ memo に乗せる retry 関連情報を整形する。
        例: `retry=gemini_image | amount_status=digit_inflation→ok | adopted=retry`
        """
        parts: list[str] = []
        if retry_attempted:
            parts.append("retry=gemini_image")
        else:
            parts.append("retry=no")
        primary_st = primary.status if primary else "-"
        retry_st = retry.status if retry else "-"
        if retry_attempted:
            parts.append(f"amount_status={primary_st}→{retry_st}")
        else:
            parts.append(f"amount_status={primary_st}")
        parts.append(f"adopted={adopted}")
        return " | ".join(parts)

    # ── 1明細の書き込み ────────────────────────────────
    def _write_item(
        self,
        file: DriveFile,
        item: ReceiptItem,
        corrected: CorrectedItem,
        idx: int,
        row: int,
        rid: str,
        cb: CashbookClient,
        ocr: OcrResult,
        now: str,
        today: str,
        validation: AmountValidation | None = None,
        primary_validation: AmountValidation | None = None,
        retry_attempted: bool = False,
        retry_validation: AmountValidation | None = None,
        adopted_engine: str = "primary",
        extraction_memo: str | None = None,
        duplicate_note: str | None = None,
    ) -> bool:
        """戻り値: True なら低信頼"""
        cb.copy_formulas_to_row(row)
        # 同じファイルの中の重複の注記も、出納帳の行を書く同じ 1 回に入れる（§11.4）。
        cb.write_cashbook_row(row, corrected, file.drive_link, error_detail=duplicate_note)
        cb.update_reservation_status(rid, ProcessStatus.WRITTEN.value)

        memo = self._item_memo(
            corrected,
            validation=validation,
            primary_validation=primary_validation,
            retry_attempted=retry_attempted,
            retry_validation=retry_validation,
            adopted_engine=adopted_engine,
            extraction_memo=extraction_memo,
        )

        cb.append_ai_log(
            self._ai_log_record(
                file,
                item,
                corrected,
                idx,
                ocr,
                now,
                needs_review=corrected.needs_review,
                memo=memo,
            )
        )

        final = ProcessStatus.LOW_CONFIDENCE if corrected.needs_review else ProcessStatus.SUCCESS
        cb.update_reservation_status(rid, final.value)
        return corrected.needs_review

    # ── 金額検証 NG を manual_entry として書き込む ─────────
    def _write_amount_invalid_as_manual(
        self,
        file: DriveFile,
        item: ReceiptItem,
        corrected: CorrectedItem,
        validation: AmountValidation,
        idx: int,
        row: int,
        rid: str,
        cb: CashbookClient,
        ocr: OcrResult,
        now: str,
        today: str,
        primary_validation: AmountValidation | None = None,
        retry_attempted: bool = False,
        retry_validation: AmountValidation | None = None,
        adopted_engine: str = "primary",
        duplicate_note: str | None = None,
    ) -> None:
        """金額検証で NG になった明細を、詳細をO列に残して manual_entry 行にする。
        candidate（corrected）の取引先・摘要・税区分・勘定科目コード等は
        書き込んだうえで、K列冒頭に `※金額要確認` 等の具体ラベルを付ける。
        AI再抽出の有無と判定遷移は memo / O列に残す。
        """
        retry_memo = self._format_retry_memo(
            primary=primary_validation or validation,
            retry_attempted=retry_attempted,
            retry=retry_validation,
            adopted=adopted_engine,
        )
        error_msg = (
            f"金額検証NG ({validation.status}): {validation.reason} / "
            f"OCR候補: {validation.matched_candidates} | {retry_memo}"
        )
        if duplicate_note:
            error_msg = f"{error_msg}／{duplicate_note}"
        logger.warning(
            f"金額検証NG → manual_entry: {file.file_name}[{idx}]: {error_msg}",
            extra={"step": "amount_invalid", "file_id": file.file_id},
        )
        label = build_review_label(amount_validation=validation)
        cb.copy_formulas_to_row(row)
        cb.write_manual_entry_row(
            row,
            file.drive_link,
            corrected.date or today,
            error_msg,
            corrected=corrected,
            short_label=label,
        )
        cb.update_reservation_status(rid, ProcessStatus.WRITTEN.value)

        cb.append_ai_log(
            AiLogRecord(
                timestamp=now,
                file_id=file.file_id,
                file_name=file.file_name,
                receipt_index=idx,
                ocr_engine=ocr.engine,
                ocr_confidence=ocr.confidence,
                date=item.date or "",
                amount=str(item.amount) if item.amount else "",
                vendor=item.vendor or "",
                description=item.description or "",
                account=item.account or "",
                tax_category=item.tax_category or "",
                corrected_account=corrected.account or "",
                corrected_tax_category=corrected.tax_category or "",
                corrections_applied=", ".join(corrected.corrections_applied),
                needs_review=True,
                memo=(
                    f"金額検証NG: {validation.reason} / "
                    f"OCR候補: {validation.matched_candidates} | {retry_memo}"
                ),
            )
        )
        cb.update_reservation_status(rid, ProcessStatus.MANUAL_ENTRY.value)

    # ── 要手入力行 ─────────────────────────────────
    def _manual_entry(
        self,
        file: DriveFile,
        cb: CashbookClient,
        msg: str,
        date: str,
        now: str,
        *,
        short_label: str | None = None,
    ) -> None:
        self._log_manual_entry(file, msg, short_label)
        if self._config.dry_run:
            return
        try:
            res = cb.reserve_rows(
                count=1, file_id=file.file_id, file_name=file.file_name, receipt_indices=[-1]
            )
            row, rid = res[0]
            cb.copy_formulas_to_row(row)
            cb.write_manual_entry_row(
                row,
                file.drive_link,
                date,
                f"{file.file_name}: {msg}",
                short_label=short_label,
            )
            cb.update_reservation_status(rid, ProcessStatus.WRITTEN.value)
            cb.update_reservation_status(rid, ProcessStatus.MANUAL_ENTRY.value)
        except RunLockLostError:
            raise
        except Exception as e:
            logger.error(f"要手入力行作成失敗: {e}", extra={"step": "manual_entry_error"})
            try:
                cb.append_process_record(
                    ProcessRecord(
                        file_id=file.file_id,
                        file_name=file.file_name,
                        receipt_index=-1,
                        mime_type=file.mime_type,
                        processed_at=now,
                        status=ProcessStatus.ERROR.value,
                        error_message=f"{msg} / 行作成も失敗: {e}",
                        retryable=True,
                        source_folder_id=file.folder_id,
                    )
                )
            except RunLockLostError:
                raise
            except Exception:
                logger.error("管理レコード記録すら失敗", exc_info=True)
