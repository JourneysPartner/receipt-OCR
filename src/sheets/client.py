"""
Google Sheets API クライアント

2つの役割:
1. マスターシートの読み書き（MasterSheetClient）
2. 各顧客の出納帳スプレッドシートへの書き込み（CashbookClient）
"""

import random
import re
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from src.compare.normalize import parse_amount_cell
from src.config import MasterConfig, SheetsConfig
from src.logging.logger import setup_logger
from src.models import (
    AiLogRecord,
    CorrectedItem,
    CustomerRow,
    DriveFile,
    ProcessRecord,
    ProcessStatus,
    ReceiptDetails,
)
from src.sheets.run_lock import RUN_LOCK_HEADERS, RunLockHeaderError

logger = setup_logger()
JST = timezone(timedelta(hours=9))

# ── 回数制限・5xx の送り直し（仕様 docs/spec_speed_phase1.md §7.1） ──
_RATE_WAITS = (2.0, 4.0, 8.0, 16.0, 32.0)  # 秒。最大 5 回送り直す
_RETRY_5XX = (500, 502, 503, 504)

# batchGet の返りが 2 つの範囲でないときの例外（範囲・ID・値を文に入れない。P11）。
_MALFORMED_BATCH_GET = "batchGet の返りが 2 つの範囲ではありません"


def _is_rate_limited(e: HttpError) -> bool:
    status = getattr(getattr(e, "resp", None), "status", None)
    if status == 429:
        return True
    # rateLimitExceeded / userRateLimitExceeded
    return status == 403 and "ateLimitExceeded" in str(e)


def _execute(request, *, idempotent: bool, sleep=time.sleep, jitter=random.random):
    """request.execute() を呼ぶ。回数制限は待って送り直す。5xx は idempotent のときだけ。

    文には status と何回目かだけを出す（範囲・値・ID は出さない。P14）。
    """
    for attempt, wait in enumerate((*_RATE_WAITS, None), start=1):
        try:
            return request.execute()
        except HttpError as e:
            status = getattr(getattr(e, "resp", None), "status", None)
            retryable = _is_rate_limited(e) or (idempotent and status in _RETRY_5XX)
            if not retryable or wait is None:
                raise
            logger.warning(
                f"Sheets で回数制限: status={status} {attempt}回目に送り直します",
                extra={"step": "sheets_retry"},
            )
            sleep(wait + jitter())


# ── 処理管理シート ─────────────────────────────────
# A..K は今までどおり。L..Q は重複の判断に使う欄（仕様 §6.4）。
PROCESS_LOG_HEADERS = [
    "fileId",
    "fileName",
    "receiptIndex",
    "mimeType",
    "processedAt",
    "status",
    "cashbookRow",
    "errorMessage",
    "retryable",
    "sourceFolderId",
    "reservationId",
    "receiptDate",
    "receiptTime",
    "amount",
    "vendor",
    "receiptNo",
    "duplicateOf",
]
_PL_FILE_ID = 0
_PL_FILE_NAME = 1
_PL_RECEIPT_INDEX = 2
_PL_PROCESSED_AT = 4
_PL_STATUS = 5
_PL_CASHBOOK_ROW = 6
_PL_RESERVATION_ID = 10
_PL_RECEIPT_DATE = 11
_PL_RECEIPT_TIME = 12
_PL_AMOUNT = 13
_PL_VENDOR = 14
_PL_RECEIPT_NO = 15
_PL_DUPLICATE_OF = 16

# 重複を照らす相手にする状態（記帳した・記帳中の明細。仕様 §6.1）
_DUPLICATE_SOURCE_STATUSES = {
    ProcessStatus.SUCCESS.value,
    ProcessStatus.LOW_CONFIDENCE.value,
    ProcessStatus.MANUAL_ENTRY.value,
    ProcessStatus.WRITTEN.value,
    ProcessStatus.RESERVED.value,
}

AI_LOG_HEADERS = [
    "timestamp",
    "fileId",
    "fileName",
    "receiptIndex",
    "OCR方式",
    "信頼度",
    "日付",
    "金額",
    "取引先",
    "摘要",
    "勘定科目候補",
    "税区分候補",
    "補正後勘定科目",
    "補正後税区分",
    "適用補正",
    "要確認",
    "メモ",
]

_BLOCKING_STATUSES = {
    ProcessStatus.RESERVED.value,
    ProcessStatus.WRITTEN.value,
    ProcessStatus.SUCCESS.value,
    ProcessStatus.LOW_CONFIDENCE.value,
    ProcessStatus.MANUAL_ENTRY.value,
}
_DONE_STATUSES = {
    ProcessStatus.SUCCESS.value,
    ProcessStatus.LOW_CONFIDENCE.value,
    ProcessStatus.MANUAL_ENTRY.value,
    ProcessStatus.WRITTEN.value,
    ProcessStatus.DUPLICATE.value,
}

# 出納帳の行を持つ「済み」の記録（行ずれの確かめ。仕様 §10.1）
_DONE_WITH_ROW_STATUSES = {
    ProcessStatus.SUCCESS.value,
    ProcessStatus.LOW_CONFIDENCE.value,
    ProcessStatus.MANUAL_ENTRY.value,
    ProcessStatus.WRITTEN.value,
}


class ProcessLogHeaderError(RuntimeError):
    """処理管理タブの L..Q の見出しが決まった並びと違う（仕様 §6.4・D6）。"""

    def __init__(self, expected: list[str], actual: list[str]):
        self.expected = list(expected)
        self.actual = list(actual)
        super().__init__("処理管理タブの L..Q の見出しが決まった並びと違います")


class ReservationStatusError(RuntimeError):
    """予約の状態を書けなかった（処理管理に予約の行が見つからない）。"""

    def __init__(self) -> None:
        super().__init__("処理管理に予約の行が見つからず、状態を書けません")


def _log_cell(value) -> str:
    """USER_ENTERED でも数値・日付に変えないよう、先頭に ' を付けた文字列にする。"""
    if value is None:
        return ""
    text = str(value)
    if not text:
        return ""
    if text.startswith("'"):
        return text
    return f"'{text}"


def _plain_cell(value) -> str:
    """表から読んだ値の先頭の ' を外し、前後の空白を除く。"""
    if value is None:
        return ""
    text = str(value).strip()
    if text.startswith("'"):
        text = text[1:]
    return text


def _build_sheets_service(credentials_path: str | None = None):
    scopes = ["https://www.googleapis.com/auth/spreadsheets"]
    if credentials_path:
        creds = service_account.Credentials.from_service_account_file(
            credentials_path, scopes=scopes
        )
    else:
        import google.auth

        creds, _ = google.auth.default(scopes=scopes)
    return build("sheets", "v4", credentials=creds)


@dataclass
class ActiveReservation:
    sheet_row: int
    cashbook_row: int
    reservation_id: str
    status: str
    processed_at: str


@dataclass(frozen=True)
class RowRequest:
    """予約したい 1 行（仕様 §5.2）。"""

    file_id: str
    file_name: str
    receipt_index: int
    details: ReceiptDetails = field(default_factory=ReceiptDetails)


@dataclass(frozen=True)
class RowWrite:
    """「入力用」の 1 行に書く中身。kind は "item"（通常の行）か "manual"（要手入力の行）。"""

    kind: str
    file_link: str
    item: CorrectedItem | None = None  # kind="item" のとき必須
    error_detail: str | None = None  # kind="item": O 列の注記
    date_hint: str = ""  # 以下は kind="manual"
    error_hint: str = ""
    corrected: CorrectedItem | None = None
    short_label: str | None = None
    amount: int | None = None


# ================================================================
# マスターシート操作
# ================================================================


class MasterSheetClient:
    """現金自動記帳マスターの読み書き"""

    _sleep = time.sleep

    def __init__(self, config: MasterConfig, credentials_path: str | None = None):
        self._config = config
        self._service = _build_sheets_service(credentials_path)
        self._sheets = self._service.spreadsheets()
        self._sleep = time.sleep

    def read_customer_rows(self) -> list[CustomerRow]:
        """マスターシートから全顧客行を読み込む"""
        sheet = self._config.sheet_name
        start = self._config.data_start_row
        cols = self._config.columns
        max_col_index = max(
            cols.customer_name,
            cols.staff,
            cols.entry_type,
            cols.folder_url,
            cols.status,
            cols.sheet_url,
            cols.category,
            cols.last_processed,
        )
        rng = f"'{sheet}'!A{start}:{_col_letter(max_col_index)}"
        result = _execute(
            self._sheets.values().get(
                spreadsheetId=self._config.spreadsheet_id,
                range=rng,
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        values = result.get("values", [])

        rows: list[CustomerRow] = []
        for i, row in enumerate(values):

            def _get(idx: int) -> str:
                return row[idx].strip() if idx < len(row) and row[idx] else ""

            name = _get(cols.customer_name)
            if not name:
                continue

            rows.append(
                CustomerRow(
                    row_number=start + i,
                    customer_name=name,
                    staff=_get(cols.staff),
                    entry_type=_get(cols.entry_type),
                    folder_url=_get(cols.folder_url),
                    status=_get(cols.status),
                    sheet_url=_get(cols.sheet_url),
                    category=_get(cols.category),
                    last_processed=_get(cols.last_processed),
                )
            )

        logger.info(f"マスター: {len(rows)} 顧客行を読み込み", extra={"step": "master_read"})
        return rows

    def update_customer_status(self, row_number: int, status: str, last_processed: str) -> None:
        """マスターの F列(状態) と I列(最終処理日時) を更新する"""
        sheet = self._config.sheet_name
        cols = self._config.columns
        data = [
            {"range": f"'{sheet}'!{_col_letter(cols.status)}{row_number}", "values": [[status]]},
            {
                "range": f"'{sheet}'!{_col_letter(cols.last_processed)}{row_number}",
                "values": [[last_processed]],
            },
        ]
        _execute(
            self._sheets.values().batchUpdate(
                spreadsheetId=self._config.spreadsheet_id,
                body={"valueInputOption": "USER_ENTERED", "data": data},
            ),
            idempotent=True,
            sleep=self._sleep,
        )

    def write_sheet_url(self, row_number: int, url: str) -> None:
        """マスターの G列にシートURLを書き戻す"""
        sheet = self._config.sheet_name
        col = self._config.columns.sheet_url
        _execute(
            self._sheets.values().update(
                spreadsheetId=self._config.spreadsheet_id,
                range=f"'{sheet}'!{_col_letter(col)}{row_number}",
                valueInputOption="USER_ENTERED",
                body={"values": [[url]]},
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        logger.info(f"マスター行{row_number}: G列にURL書き戻し", extra={"step": "master_write_url"})


# ================================================================
# 顧客ごとの出納帳スプレッドシート操作
# ================================================================


class CashbookClient:
    """1顧客の出納帳スプレッドシートへの読み書き。

    記帳対象タブ名は `config.cashbook_sheet_name`（既定: `入力用`）で固定。
    スプレッドシートのファイル名とは別概念。
    """

    _sleep = time.sleep

    def __init__(
        self,
        config: SheetsConfig,
        spreadsheet_id: str,
        credentials_path: str | None = None,
    ):
        self._config = config
        self._spreadsheet_id = spreadsheet_id
        self._service = _build_sheets_service(credentials_path)
        self._sheets = self._service.spreadsheets()
        self._sleep = time.sleep
        self._sheet_id_cache: dict[str, int] = {}
        # 予約 ID → 処理管理の行番号（予約の確かめで自分の ID を見た行だけ。§7.3）
        self._reservation_rows: dict[str, int] = {}
        # 勘定科目名 → コード の参照表（シート Q:R から構築）。None 未取得、{} 取得済み空
        self._account_code_cache: dict[str, str] | None = None
        # 書き込みの直前に呼ぶ確かめ（仕様 4.6 の 1）。既定は何もしない。
        self._write_guard: Callable[[], None] = lambda: None

    def set_write_guard(self, fn: Callable[[], None] | None = None) -> None:
        """書き込みの入口で最初に呼ぶ関数を決める（None なら何もしない）。"""
        self._write_guard = fn if fn is not None else (lambda: None)

    def _guard_write(self) -> None:
        """書き込みの入口の最初の確かめ。名乗りが失われていれば例外を上げる。"""
        guard = getattr(self, "_write_guard", None)
        if guard is not None:
            guard()

    @property
    def cashbook_sheet_name(self) -> str:
        """記帳対象タブ名（固定）"""
        return self._config.cashbook_sheet_name

    # ── 勘定科目名の正規化（表記揺れ吸収） ───────────────
    def _canonicalize_account(self, name: str | None) -> str:
        """AI が返した勘定科目名を、R列側の正規名に揃える。
        account_alias_map にエントリがあればその値を返し、無ければ入力をそのまま返す。
        例: 「接待交際費」→「交際費」
        """
        if not name:
            return ""
        key = name.strip()
        return self._config.account_alias_map.get(key, key)

    # ── 勘定科目コード参照表（シート内 Q:R） ─────────────
    def _account_code_lookup(self) -> dict[str, str]:
        """記帳対象タブ内の Q:R 対応表を読み取り、
        {勘定科目名(R列値): コード(Q列値)} の dict を返す。
        インスタンス内でキャッシュ。"""
        if self._account_code_cache is not None:
            return self._account_code_cache

        cfg = self._config
        q_col = cfg.account_code_column
        r_col = cfg.account_name_column
        lo, hi = min(q_col, r_col), max(q_col, r_col)
        start = cfg.account_table_start_row
        rng = f"'{self.cashbook_sheet_name}'!{_col_letter(lo)}{start}:{_col_letter(hi)}"

        try:
            resp = _execute(
                self._sheets.values().get(spreadsheetId=self._spreadsheet_id, range=rng),
                idempotent=True,
                sleep=self._sleep,
            )
        except HttpError:
            self._account_code_cache = {}
            return self._account_code_cache

        code_off = q_col - lo
        name_off = r_col - lo
        lookup: dict[str, str] = {}
        for row in resp.get("values", []):
            code = str(row[code_off]).strip() if code_off < len(row) and row[code_off] else ""
            name = str(row[name_off]).strip() if name_off < len(row) and row[name_off] else ""
            if code and name:
                lookup[name] = code

        self._account_code_cache = lookup
        logger.info(
            f"勘定科目コード参照表: {len(lookup)} 件読み込み",
            extra={"step": "account_code_lookup"},
        )
        return lookup

    # ── シート ID ──────────────────────────────────
    def _get_sheet_id(self, sheet_name: str) -> int:
        if sheet_name in self._sheet_id_cache:
            return self._sheet_id_cache[sheet_name]
        meta = _execute(
            self._sheets.get(
                spreadsheetId=self._spreadsheet_id,
                fields="sheets.properties",
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        self._sheet_id_cache.clear()
        for s in meta.get("sheets", []):
            p = s["properties"]
            self._sheet_id_cache[p["title"]] = p["sheetId"]
        return self._sheet_id_cache[sheet_name]

    # ── 処理管理シート全行 ─────────────────────────────
    def _read_process_log_all(self) -> list[list[str]]:
        sheet = self._config.process_log_sheet_name
        try:
            r = _execute(
                self._sheets.values().get(
                    spreadsheetId=self._spreadsheet_id,
                    range=f"'{sheet}'!A:Q",
                ),
                idempotent=True,
                sleep=self._sleep,
            )
        except HttpError:
            return []
        return r.get("values", [])

    def _process_log_tab_exists(self) -> bool:
        name = self._config.process_log_sheet_name
        meta = _execute(
            self._sheets.get(
                spreadsheetId=self._spreadsheet_id,
                fields="sheets.properties.title",
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        return any(
            str(s.get("properties", {}).get("title", "")) == name for s in meta.get("sheets", [])
        )

    def _read_process_log_strict(self) -> list[list[str]]:
        """顧客の始めに読む処理管理（仕様 §11.5）。

        タブがあるのに読めないときは例外にする（429 などもそのまま上げる）。
        タブが無い（dry_run の新しい出納帳）ときだけ空。ほかの呼び出し元は
        `_read_process_log_all` のまま変えない。
        """
        if not self._process_log_tab_exists():
            return []
        sheet = self._config.process_log_sheet_name
        r = _execute(
            self._sheets.values().get(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:Q",
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        return r.get("values", [])

    def _read_process_log_for_update(self) -> list[list[str]]:
        """状態を書く直前に処理管理 A:Q を読む（仕様 §5.2）。

        読めなければ例外をそのまま上げる（空として進めない。S2）。
        タブの有無は確かめない。
        """
        sheet = self._config.process_log_sheet_name
        r = _execute(
            self._sheets.values().get(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:Q",
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        return r.get("values", [])

    # ── 使用済みの行と処理管理を 1 回で読む（§7.2） ───────────
    def _read_occupied_and_log(self) -> tuple[set[int], list[list[str]]]:
        """「入力用」の使用済みの行と、処理管理 A:Q を 1 回の batchGet で読む。

        読めなければ例外をそのまま上げる（P11）。空として進めない。
        `occupied_check_columns` が空なら使用済みは読まず、処理管理だけを読む。
        """
        log_sheet = self._config.process_log_sheet_name
        log_range = f"'{log_sheet}'!A:Q"
        cols = self._config.occupied_check_columns
        if not cols:
            result = _execute(
                self._sheets.values().get(
                    spreadsheetId=self._spreadsheet_id,
                    range=log_range,
                ),
                idempotent=True,
                sleep=self._sleep,
            )
            return set(), result.get("values", [])

        sheet = self.cashbook_sheet_name
        start = self._config.cashbook_data_start_row
        lo, hi = min(cols), max(cols)
        occupied_range = f"'{sheet}'!{_col_letter(lo)}{start}:{_col_letter(hi)}"
        result = _execute(
            self._sheets.values().batchGet(
                spreadsheetId=self._spreadsheet_id,
                ranges=[occupied_range, log_range],
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        ranges = result.get("valueRanges", []) or []
        if not isinstance(ranges, list) or len(ranges) != 2:
            raise RuntimeError(_MALFORMED_BATCH_GET)
        occupied_values = ranges[0].get("values", [])
        log_values = ranges[1].get("values", [])
        return self._occupied_from_values(occupied_values), log_values

    def _read_links_and_log(self) -> tuple[dict[int, str] | None, list[list[str]]]:
        """「入力用」のファイルリンクの列と処理管理 A:Q を 1 回の batchGet で読む。

        リンクの列を確かめられないときは `None` と処理管理を返す（仕様 §5.5.1）。
        読めなければ例外をそのまま上げる（空として進めない。S2）。
        """
        raw_col = self._config.cashbook_column_map.get("ファイルリンク")
        if (
            not isinstance(raw_col, int)
            or isinstance(raw_col, bool)
            or raw_col < 0
            or raw_col in self._config.protected_columns
        ):
            return None, self._read_process_log_for_update()

        sheet = self.cashbook_sheet_name
        start = self._config.cashbook_data_start_row
        link_col = _col_letter(raw_col)
        link_range = f"'{sheet}'!{link_col}{start}:{link_col}"
        log_sheet = self._config.process_log_sheet_name
        result = _execute(
            self._sheets.values().batchGet(
                spreadsheetId=self._spreadsheet_id,
                ranges=[link_range, f"'{log_sheet}'!A:Q"],
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        ranges = result.get("valueRanges", []) or []
        if not isinstance(ranges, list) or len(ranges) != 2:
            raise RuntimeError(_MALFORMED_BATCH_GET)
        link_values = ranges[0].get("values", [])
        log_values = ranges[1].get("values", [])

        links: dict[int, str] = {}
        for i, row in enumerate(link_values):
            cell = row[0] if row else None
            text = "" if cell is None else str(cell).strip()
            if text:
                links[start + i] = text
        return links, log_values

    def _occupied_from_values(self, values: list[list]) -> set[int]:
        """使用済みの行の値を、出納帳の行番号の集合にする。"""
        cols = self._config.occupied_check_columns
        if not cols:
            return set()
        start = self._config.cashbook_data_start_row
        lo = min(cols)
        offsets = [c - lo for c in cols]
        occupied: set[int] = set()
        for i, row in enumerate(values):
            for off in offsets:
                if off < len(row) and row[off] and str(row[off]).strip():
                    occupied.add(start + i)
                    break
        return occupied

    @staticmethod
    def _active_from_log(values: list[list[str]]) -> dict[int, list[ActiveReservation]]:
        """処理管理 A:Q の値から、有効な予約（出納帳の行 → 予約）にする。"""
        result: dict[int, list[ActiveReservation]] = {}
        for i, row in enumerate(values[1:], start=2):
            if len(row) <= _PL_CASHBOOK_ROW:
                continue
            st = row[_PL_STATUS] if len(row) > _PL_STATUS else ""
            if st not in (ProcessStatus.RESERVED.value, ProcessStatus.WRITTEN.value):
                continue
            try:
                cb = int(row[_PL_CASHBOOK_ROW])
            except (ValueError, TypeError):
                continue
            rid = row[_PL_RESERVATION_ID] if len(row) > _PL_RESERVATION_ID else ""
            pa = row[_PL_PROCESSED_AT] if len(row) > _PL_PROCESSED_AT else ""
            result.setdefault(cb, []).append(
                ActiveReservation(
                    sheet_row=i,
                    cashbook_row=cb,
                    reservation_id=rid,
                    status=st,
                    processed_at=pa,
                )
            )
        return result

    @staticmethod
    def _written_reserved_rows(values: list[list[str]], links: dict[int, str] | None) -> set[int]:
        """出納帳の行に自分のファイルのリンクがある `reserved` の行番号（§5.5.2・§10.1・§10.5）。

        状態 `written` にする処理管理の行番号（2 始まり）を返す。読み書きをせず、
        例外も投げない。期限（`processed_at`）は見ない。

        そのファイルの「行を持つ済みの記録」が 1 つでも今も自分の行にそのファイルの
        リンクを持たない（行がずれた）ファイルは、`reserved` を 1 つも書き済みにしない。
        同じファイルの `reserved` のうちリンクを持たない最も小さい出納帳の行より
        後ろの `reserved` も書き済みにしない（行はずれの印。§10.5）。
        """
        if links is None:
            return set()

        def expected_link(file_id: str) -> str:
            return DriveFile(file_id=file_id, file_name="", mime_type="", folder_id="").drive_link

        # 行がずれた印が付いたファイル ID。済みの記録のリンクが自分の行と違えば印。
        shifted: set[str] = set()
        for row in values[1:]:
            if len(row) <= _PL_CASHBOOK_ROW or len(row) <= _PL_STATUS:
                continue
            if row[_PL_STATUS] not in _DONE_WITH_ROW_STATUSES:
                continue
            raw_file_id = row[_PL_FILE_ID] if len(row) > _PL_FILE_ID else ""
            file_id = "" if raw_file_id is None else str(raw_file_id).strip()
            if not file_id:
                continue
            try:
                row_number = int(row[_PL_CASHBOOK_ROW])
            except (ValueError, TypeError):
                continue
            if links.get(row_number) != expected_link(file_id):
                shifted.add(file_id)

        # 同じファイルの `reserved` のうち、出納帳の行にそのファイルのリンクが無い
        # 最も小さい行番号（`u`）。これより後ろの `reserved` は書き済みにしない
        # （§10.5。どの書き方でも行は小さい順に書くので、後ろにリンクがあればずれ）。
        first_unlinked: dict[str, int] = {}
        for row in values[1:]:
            if len(row) <= _PL_CASHBOOK_ROW or len(row) <= _PL_STATUS:
                continue
            if row[_PL_STATUS] != ProcessStatus.RESERVED.value:
                continue
            raw_file_id = row[_PL_FILE_ID] if len(row) > _PL_FILE_ID else ""
            file_id = "" if raw_file_id is None else str(raw_file_id).strip()
            if not file_id:
                continue
            try:
                row_number = int(row[_PL_CASHBOOK_ROW])
            except (ValueError, TypeError):
                continue
            if links.get(row_number) == expected_link(file_id):
                continue
            current = first_unlinked.get(file_id)
            if current is None or row_number < current:
                first_unlinked[file_id] = row_number

        active = CashbookClient._active_from_log(values)
        promoted: set[int] = set()
        for i, row in enumerate(values[1:], start=2):
            if len(row) <= _PL_CASHBOOK_ROW or len(row) <= _PL_STATUS:
                continue
            if row[_PL_STATUS] != ProcessStatus.RESERVED.value:
                continue
            raw_file_id = row[_PL_FILE_ID] if len(row) > _PL_FILE_ID else ""
            file_id = "" if raw_file_id is None else str(raw_file_id).strip()
            if not file_id or file_id in shifted:
                continue
            try:
                cashbook_row = int(row[_PL_CASHBOOK_ROW])
            except (ValueError, TypeError):
                continue
            limit = first_unlinked.get(file_id)
            if limit is not None and cashbook_row > limit:
                continue
            if len(active.get(cashbook_row, [])) != 1:
                continue
            if links.get(cashbook_row) == expected_link(file_id):
                promoted.add(i)
        return promoted

    # ── 有効予約 ───────────────────────────────────
    def get_active_reservations(self) -> dict[int, list[ActiveReservation]]:
        return self._active_from_log(self._read_process_log_all())

    # ── 使用済み行 ─────────────────────────────────
    def _get_occupied_rows(self) -> set[int]:
        cols = self._config.occupied_check_columns
        if not cols:
            return set()
        sheet = self.cashbook_sheet_name
        start = self._config.cashbook_data_start_row
        lo, hi = min(cols), max(cols)
        rng = f"'{sheet}'!{_col_letter(lo)}{start}:{_col_letter(hi)}"
        r = _execute(
            self._sheets.values().get(
                spreadsheetId=self._spreadsheet_id,
                range=rng,
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        return self._occupied_from_values(r.get("values", []))

    # ── 空き行 ──────────────────────────────────
    def find_available_rows(self, count: int) -> list[int]:
        occupied, log = self._read_occupied_and_log()
        active = self._active_from_log(log)
        blocked = occupied | set(active.keys())
        start = self._config.cashbook_data_start_row
        avail: list[int] = []
        c = start
        while len(avail) < count:
            if c not in blocked:
                avail.append(c)
            c += 1
            if c > start + 10000:
                raise RuntimeError(f"空き行なし ({start}〜{c})")
        return avail

    # ── 行予約 ──────────────────────────────────
    def reserve_rows(
        self,
        count: int,
        file_id: str,
        file_name: str,
        receipt_indices: list[int],
        details: dict[int, ReceiptDetails] | None = None,
    ) -> list[tuple[int, str]]:
        """行を予約し、L〜P も同じ 1 回の追記で書く（仕様 §11.4）。

        `details` は明細の番号（`receipt_indices` の値）→ 処理管理に書く値。
        渡さなければ L〜P は空（今までの呼び方）。
        """
        self._guard_write()
        now = datetime.now(JST).isoformat()
        details = details or {}
        for attempt in range(3):
            rows = self.find_available_rows(count)
            reservations: list[tuple[int, str]] = []
            for row, idx in zip(rows, receipt_indices):
                rid = str(uuid.uuid4())
                self.append_process_record(
                    ProcessRecord(
                        file_id=file_id,
                        file_name=file_name,
                        receipt_index=idx,
                        processed_at=now,
                        status=ProcessStatus.RESERVED.value,
                        cashbook_row=row,
                        reservation_id=rid,
                        details=details.get(idx, ReceiptDetails()),
                    )
                )
                reservations.append((row, rid))

            my_rids = {r for _, r in reservations}
            occupied, log = self._read_occupied_and_log()
            active = self._active_from_log(log)
            conflict = False
            for row, _ in reservations:
                if row in occupied:
                    conflict = True
                    break
                if any(a.reservation_id not in my_rids for a in active.get(row, [])):
                    conflict = True
                    break
            if not conflict:
                self._remember_reservation_rows(my_rids, active)
                logger.info(f"行予約成功: {rows}", extra={"step": "row_reserve"})
                return reservations
            for _, rid in reservations:
                self.update_reservation_status(rid, ProcessStatus.EXPIRED.value)

        rows = self.find_available_rows(count)
        res: list[tuple[int, str]] = []
        for row, idx in zip(rows, receipt_indices):
            rid = str(uuid.uuid4())
            self.append_process_record(
                ProcessRecord(
                    file_id=file_id,
                    file_name=file_name,
                    receipt_index=idx,
                    processed_at=now,
                    status=ProcessStatus.RESERVED.value,
                    cashbook_row=row,
                    reservation_id=rid,
                    details=details.get(idx, ReceiptDetails()),
                )
            )
            res.append((row, rid))
        return res

    # ── 行予約（複数ファイル分をまとめる） ─────────────
    def reserve_rows_group(
        self, entries: list[RowRequest | ProcessRecord]
    ) -> list[tuple[int, str]]:
        """予約を 1 回の追記にまとめる（仕様 §5.4）。

        `entries` は処理管理に足す行を足したい順に並べたもの。`RowRequest` は
        予約する行、`ProcessRecord` はそのまま足す行（重複の記録）。
        戻り値は `RowRequest` の順の (出納帳の行, 予約 ID)。
        重複の記録は最初の追記にだけ入れる（W4）。
        """
        self._guard_write()
        requests = [e for e in entries if isinstance(e, RowRequest)]
        if not requests:
            self.append_process_records([e for e in entries if isinstance(e, ProcessRecord)])
            return []

        now = datetime.now(JST).isoformat()
        for attempt in range(3):
            rows = self.find_available_rows(len(requests))
            reservation_records: list[ProcessRecord] = []
            reservations: list[tuple[int, str]] = []
            for row, request in zip(rows, requests):
                rid = str(uuid.uuid4())
                reservation_records.append(
                    ProcessRecord(
                        file_id=request.file_id,
                        file_name=request.file_name,
                        receipt_index=request.receipt_index,
                        processed_at=now,
                        status=ProcessStatus.RESERVED.value,
                        cashbook_row=row,
                        reservation_id=rid,
                        details=request.details,
                    )
                )
                reservations.append((row, rid))

            if attempt == 0:
                # 足したい順のまま、RowRequest の所を予約の record にする。
                ordered: list[ProcessRecord] = []
                by_request = iter(reservation_records)
                for entry in entries:
                    if isinstance(entry, RowRequest):
                        ordered.append(next(by_request))
                    elif isinstance(entry, ProcessRecord):
                        ordered.append(entry)
                self.append_process_records(ordered)
            else:
                # やり直しでは重複の記録を足さない（W4）。
                self.append_process_records(list(reservation_records))

            my_rids = {rid for _, rid in reservations}
            occupied, log = self._read_occupied_and_log()
            active = self._active_from_log(log)
            conflict = False
            for row, _ in reservations:
                if row in occupied:
                    conflict = True
                    break
                if any(a.reservation_id not in my_rids for a in active.get(row, [])):
                    conflict = True
                    break
            if not conflict:
                self._remember_reservation_rows(my_rids, active)
                logger.info(f"行予約成功: {rows}", extra={"step": "row_reserve"})
                return reservations

            # この回の自分の予約だけを期限切れにする。確かめで見た行が 1 つに
            # 決まる物は 1 回の batchUpdate にまとめる（§5.4）。
            rows_by_rid: dict[str, list[int]] = {}
            for active_reservations in active.values():
                for a in active_reservations:
                    rows_by_rid.setdefault(a.reservation_id, []).append(a.sheet_row)
            sheet = self._config.process_log_sheet_name
            data: list[dict] = []
            missing: list[str] = []
            for _row, rid in reservations:
                found = rows_by_rid.get(rid, [])
                if len(found) == 1:
                    data.append(
                        {
                            "range": f"'{sheet}'!F{found[0]}",
                            "values": [[ProcessStatus.EXPIRED.value]],
                        }
                    )
                else:
                    missing.append(rid)
            if data:
                _execute(
                    self._sheets.values().batchUpdate(
                        spreadsheetId=self._spreadsheet_id,
                        body={"valueInputOption": "RAW", "data": data},
                    ),
                    idempotent=True,
                    sleep=self._sleep,
                )
            for rid in missing:
                self.update_reservation_status(rid, ProcessStatus.EXPIRED.value)

        # 3 回ぶつかった後は、今と同じく確かめをしない最後の予約（行は覚えない）。
        rows = self.find_available_rows(len(requests))
        res: list[tuple[int, str]] = []
        final_records: list[ProcessRecord] = []
        for row, request in zip(rows, requests):
            rid = str(uuid.uuid4())
            final_records.append(
                ProcessRecord(
                    file_id=request.file_id,
                    file_name=request.file_name,
                    receipt_index=request.receipt_index,
                    processed_at=now,
                    status=ProcessStatus.RESERVED.value,
                    cashbook_row=row,
                    reservation_id=rid,
                    details=request.details,
                )
            )
            res.append((row, rid))
        self.append_process_records(final_records)
        return res

    # ── 予約ステータス更新 ─────────────────────────────
    def _remember_reservation_rows(
        self,
        my_rids: set[str],
        active: dict[int, list[ActiveReservation]],
    ) -> None:
        """確かめで見た自分の予約 ID の行番号を覚える（§7.3）。

        同じ予約 ID が 2 行以上に見つかったら覚えない（読み直しへ回す）。
        見つからなかった予約 ID も覚えない。
        """
        rows_by_rid: dict[str, list[int]] = {}
        for reservations in active.values():
            for a in reservations:
                rows_by_rid.setdefault(a.reservation_id, []).append(a.sheet_row)
        remembered = getattr(self, "_reservation_rows", None)
        if remembered is None:
            remembered = self._reservation_rows = {}
        for rid in my_rids:
            rows = rows_by_rid.get(rid, [])
            if len(rows) == 1:
                remembered[rid] = rows[0]

    def update_reservation_status(self, reservation_id: str, new_status: str) -> bool:
        self._guard_write()
        sheet = self._config.process_log_sheet_name
        remembered = getattr(self, "_reservation_rows", {})
        row_number = remembered.get(reservation_id)
        if row_number is not None:
            _execute(
                self._sheets.values().update(
                    spreadsheetId=self._spreadsheet_id,
                    range=f"'{sheet}'!F{row_number}",
                    valueInputOption="RAW",
                    body={"values": [[new_status]]},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
            return True
        # 覚えが無ければ読み直して探す。見つからなければ 1 回だけ読み直す
        # （間に待ちは入れない。仕様 §5.3）。読めないときは例外をそのまま上げる。
        for _ in range(2):
            values = self._read_process_log_for_update()
            for i, row in enumerate(values[1:], start=2):
                if len(row) > _PL_RESERVATION_ID and row[_PL_RESERVATION_ID] == reservation_id:
                    _execute(
                        self._sheets.values().update(
                            spreadsheetId=self._spreadsheet_id,
                            range=f"'{sheet}'!F{i}",
                            valueInputOption="RAW",
                            body={"values": [[new_status]]},
                        ),
                        idempotent=True,
                        sleep=self._sleep,
                    )
                    return True
        logger.error(
            f"予約の状態を書けません: 処理管理に予約の行がありません 状態={new_status}",
            extra={"step": "reservation_status_missing"},
        )
        return False

    # ── 予約ステータス更新（まとめる） ─────────────────
    def update_reservation_statuses(self, updates: list[tuple[str, str]]) -> None:
        """(予約 ID, 新しい状態) を 1 回の batchUpdate にまとめる（仕様 §5.8）。

        覚えの無い予約 ID は、今の「読み直して探す」へ 1 件ずつ回す（W9）。
        """
        self._guard_write()
        if not updates:
            return
        sheet = self._config.process_log_sheet_name
        remembered = getattr(self, "_reservation_rows", {})
        data: list[dict] = []
        unknown: list[tuple[str, str]] = []
        for rid, new_status in updates:
            row_number = remembered.get(rid)
            if row_number is None:
                unknown.append((rid, new_status))
            else:
                data.append({"range": f"'{sheet}'!F{row_number}", "values": [[new_status]]})
        if data:
            _execute(
                self._sheets.values().batchUpdate(
                    spreadsheetId=self._spreadsheet_id,
                    body={"valueInputOption": "RAW", "data": data},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
        for rid, new_status in unknown:
            self.update_reservation_status(rid, new_status)

    # ── stale reserved 回収 ────────────────────────────
    def cleanup_stale_reservations(self, ttl_minutes: int = 30) -> int:
        self._guard_write()
        links, values = self._read_links_and_log()
        promote = self._written_reserved_rows(values, links)
        sheet = self._config.process_log_sheet_name
        cutoff = datetime.now(JST) - timedelta(minutes=ttl_minutes)
        expire: set[int] = set()
        for i, row in enumerate(values[1:], start=2):
            if len(row) <= _PL_STATUS or row[_PL_STATUS] != ProcessStatus.RESERVED.value:
                continue
            if i in promote:
                continue
            pa = row[_PL_PROCESSED_AT] if len(row) > _PL_PROCESSED_AT else ""
            try:
                t = datetime.fromisoformat(pa)
                if t.tzinfo is None:
                    t = t.replace(tzinfo=JST)
            except (ValueError, TypeError):
                continue
            if t < cutoff:
                expire.add(i)
        if not promote and not expire:
            return 0

        data = [
            {
                "range": f"'{sheet}'!F{row_number}",
                "values": [
                    [
                        ProcessStatus.WRITTEN.value
                        if row_number in promote
                        else ProcessStatus.EXPIRED.value
                    ]
                ],
            }
            for row_number in sorted(promote | expire)
        ]
        _execute(
            self._sheets.values().batchUpdate(
                spreadsheetId=self._spreadsheet_id,
                body={"valueInputOption": "RAW", "data": data},
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        if promote:
            logger.warning(
                f"書き済みの reserved {len(promote)} 件を written にしました",
                extra={"step": "cleanup_promoted"},
            )
        if expire:
            logger.info(f"stale reserved {len(expire)} 件回収", extra={"step": "cleanup"})
        return len(expire)

    # ── stale written 復旧 ─────────────────────────────
    def recover_stale_written(self, ttl_minutes: int = 30) -> int:
        self._guard_write()
        values = self._read_process_log_all()
        sheet = self._config.process_log_sheet_name
        cutoff = datetime.now(JST) - timedelta(minutes=ttl_minutes)
        occupied = self._get_occupied_rows()
        count = 0
        for i, row in enumerate(values[1:], start=2):
            if len(row) <= _PL_STATUS or row[_PL_STATUS] != ProcessStatus.WRITTEN.value:
                continue
            pa = row[_PL_PROCESSED_AT] if len(row) > _PL_PROCESSED_AT else ""
            try:
                t = datetime.fromisoformat(pa)
                if t.tzinfo is None:
                    t = t.replace(tzinfo=JST)
            except (ValueError, TypeError):
                continue
            if t >= cutoff:
                continue
            try:
                cb = int(row[_PL_CASHBOOK_ROW])
            except (ValueError, TypeError):
                continue
            new_st = ProcessStatus.SUCCESS.value if cb in occupied else ProcessStatus.EXPIRED.value
            _execute(
                self._sheets.values().update(
                    spreadsheetId=self._spreadsheet_id,
                    range=f"'{sheet}'!F{i}",
                    valueInputOption="RAW",
                    body={"values": [[new_st]]},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
            count += 1
        if count:
            logger.info(f"stale written {count} 件復旧", extra={"step": "recover"})
        return count

    # ── 数式コピー ─────────────────────────────────
    def copy_formulas_to_row(self, target_row: int) -> None:
        self._guard_write()
        cols = self._config.formula_copy_columns
        if not cols:
            return
        sid = self._get_sheet_id(self.cashbook_sheet_name)
        src = max(target_row - 1, self._config.cashbook_data_start_row)
        if src == target_row:
            return
        reqs = [
            {
                "copyPaste": {
                    "source": {
                        "sheetId": sid,
                        "startRowIndex": src - 1,
                        "endRowIndex": src,
                        "startColumnIndex": c,
                        "endColumnIndex": c + 1,
                    },
                    "destination": {
                        "sheetId": sid,
                        "startRowIndex": target_row - 1,
                        "endRowIndex": target_row,
                        "startColumnIndex": c,
                        "endColumnIndex": c + 1,
                    },
                    "pasteType": "PASTE_FORMULA",
                    "pasteOrientation": "NORMAL",
                }
            }
            for c in cols
        ]
        _execute(
            self._sheets.batchUpdate(
                spreadsheetId=self._spreadsheet_id,
                body={"requests": reqs},
            ),
            idempotent=True,
            sleep=self._sleep,
        )

    # ── 数式コピー（複数行をまとめる） ─────────────────
    def copy_formulas_to_rows(self, rows: list[int]) -> None:
        """数式の写しを 1 回の batchUpdate にまとめる（仕様 §5.5）。

        行番号の小さい順に並べ、各行の要求は `copy_formulas_to_row` と同じ
        （開始行そのものは飛ばす。W10）。
        """
        self._guard_write()
        cols = self._config.formula_copy_columns
        if not cols or not rows:
            return
        start_row = self._config.cashbook_data_start_row
        pairs: list[tuple[int, int]] = []
        for target_row in sorted(rows):
            src = max(target_row - 1, start_row)
            if src == target_row:
                continue
            pairs.append((src, target_row))
        if not pairs:
            return
        sid = self._get_sheet_id(self.cashbook_sheet_name)
        reqs = [
            {
                "copyPaste": {
                    "source": {
                        "sheetId": sid,
                        "startRowIndex": src - 1,
                        "endRowIndex": src,
                        "startColumnIndex": c,
                        "endColumnIndex": c + 1,
                    },
                    "destination": {
                        "sheetId": sid,
                        "startRowIndex": target_row - 1,
                        "endRowIndex": target_row,
                        "startColumnIndex": c,
                        "endColumnIndex": c + 1,
                    },
                    "pasteType": "PASTE_FORMULA",
                    "pasteOrientation": "NORMAL",
                }
            }
            for src, target_row in pairs
            for c in cols
        ]
        _execute(
            self._sheets.batchUpdate(
                spreadsheetId=self._spreadsheet_id,
                body={"requests": reqs},
            ),
            idempotent=True,
            sleep=self._sleep,
        )

    # ── 出納帳: 通常行 ─────────────────────────────────
    def write_cashbook_row(
        self,
        row: int,
        item: CorrectedItem,
        file_link: str,
        *,
        error_detail: str | None = None,
    ) -> int:
        """実シート構成に合わせた書き込み:
        A=リンク, B=日付, C=勘定科目コード（変換可能時のみ）,
        D=保護(数式), F=取引先, G=税区分, K=摘要, M=支出金額, N=保護(数式)。
        vals に含まれないフィールドは一切書き込まない（既存値/数式を保護する）。
        `error_detail` は O 列（同じファイルの中の重複の注記。仕様 §5・§11.4）。
        """
        self._guard_write()
        data = self._cashbook_row_data(row, item, file_link, error_detail=error_detail)
        if data:
            _execute(
                self._sheets.values().batchUpdate(
                    spreadsheetId=self._spreadsheet_id,
                    body={"valueInputOption": "USER_ENTERED", "data": data},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
        return row

    def _cashbook_row_data(
        self,
        row: int,
        item: CorrectedItem,
        file_link: str,
        *,
        error_detail: str | None = None,
    ) -> list[dict]:
        """write_cashbook_row が送る data（range と values の並び）。"""
        sheet = self.cashbook_sheet_name
        col_map = self._config.cashbook_column_map
        prot = set(self._config.protected_columns)

        vals: dict[str, object] = {
            "ファイルリンク": file_link,
            "日付": item.date or "",
            "取引先": item.vendor or "",
            "税区分": item.tax_category or "",
            "摘要": item.description or "",
        }
        # 支出金額は支出時のみ書き込む
        if item.is_expense and item.amount:
            vals["支出金額"] = item.amount
        elif (not item.is_expense) and item.amount:
            vals["収入金額"] = item.amount

        # 勘定科目コードはシート内 Q:R 参照表で引く。
        # AI 抽出の勘定科目名を account_alias_map で正規化してから R列を参照する。
        # 一致しなければ C列は書き込まない（既存値/数式を保護）。
        if item.account:
            canonical = self._canonicalize_account(item.account)
            code = self._account_code_lookup().get(canonical)
            if code:
                vals["勘定科目コード"] = code

        # vals に入っているフィールドだけ書く。未登録列は触らない。
        data = [
            {"range": f"'{sheet}'!{_col_letter(ci)}{row}", "values": [[vals[fn]]]}
            for fn, ci in col_map.items()
            if ci not in prot and fn in vals
        ]
        err_col = self._config.error_detail_column
        if error_detail and err_col is not None and err_col not in prot:
            data.append(
                {
                    "range": f"'{sheet}'!{_col_letter(err_col)}{row}",
                    "values": [[error_detail]],
                }
            )
        return data

    # ── 出納帳: 要手入力行 ─────────────────────────────
    # 書き込み仕様:
    #   A列: ファイルリンク
    #   B列: 日付（推定 or 処理日）
    #   C列: 勘定科目コード（candidate がコード解決できるなら書く）
    #   F列: 取引先候補（candidate.vendor）
    #   G列: 税区分候補（candidate.tax_category）
    #   K列: ラベル + 摘要候補
    #   M列: 通常は書かない（金額NGのため）。読み手の間で金額が合った要確認の行だけ、
    #        呼び出し側が `amount`（主の画像からの金額）を渡したときに書く（仕様 §5）
    #   O列 (error_detail_column): エラー詳細（長文）
    #   D/N など保護列: 触らない（数式は事前にコピー済み）
    MANUAL_ENTRY_SHORT_LABEL = "※要手入力"

    def write_manual_entry_row(
        self,
        row: int,
        file_link: str,
        date_hint: str,
        error_hint: str,
        *,
        corrected: CorrectedItem | None = None,
        short_label: str | None = None,
        amount: int | None = None,
    ) -> int:
        """要手入力行を書き込む。

        candidate (= corrected) があれば、A/B/C/F/G/K に候補を埋める。
        K列は「{short_label} / 摘要候補」の形式。摘要候補が無ければラベルのみ。
        金額は signal が壊れている前提で書かない（M列を触らない）。
        ただし `amount`（1 以上の整数。読み手の間で金額が合った要確認の行）を渡した
        ときだけ M列にも書く。`amount` が None・1 未満・bool・整数でない・
        `支出金額` の列が無い・守る列のときは M列を触らない（仕様 §5）。
        """
        self._guard_write()
        data = self._manual_entry_row_data(
            row,
            file_link,
            date_hint,
            error_hint,
            corrected=corrected,
            short_label=short_label,
            amount=amount,
        )
        if data:
            _execute(
                self._sheets.values().batchUpdate(
                    spreadsheetId=self._spreadsheet_id,
                    body={"valueInputOption": "USER_ENTERED", "data": data},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
        return row

    def _manual_entry_row_data(
        self,
        row: int,
        file_link: str,
        date_hint: str,
        error_hint: str,
        *,
        corrected: CorrectedItem | None = None,
        short_label: str | None = None,
        amount: int | None = None,
    ) -> list[dict]:
        """write_manual_entry_row が送る data。"""
        sheet = self.cashbook_sheet_name
        col_map = self._config.cashbook_column_map
        prot = set(self._config.protected_columns)
        err_col = self._config.error_detail_column
        label = short_label or self.MANUAL_ENTRY_SHORT_LABEL

        vals: dict[str, object] = {
            "ファイルリンク": file_link,
            "日付": date_hint,
        }
        # 読み手の間で金額が合った行だけ、M列に書く（列の対応に無い・守る列なら
        # 下の data の組み立てで落ちる）。1 以上の整数だけを書く。
        if isinstance(amount, int) and not isinstance(amount, bool) and amount >= 1:
            vals["支出金額"] = amount
        if corrected is not None:
            if corrected.date:
                vals["日付"] = corrected.date
            if corrected.vendor:
                vals["取引先"] = corrected.vendor
            if corrected.tax_category:
                vals["税区分"] = corrected.tax_category
            # 摘要欄は「ラベル / 候補」で残す
            if corrected.description:
                vals["摘要"] = f"{label} / {corrected.description}"
            else:
                vals["摘要"] = label
            # C列コードは Q:R で解決できる時だけ
            if corrected.account:
                canonical = self._canonicalize_account(corrected.account)
                code = self._account_code_lookup().get(canonical)
                if code:
                    vals["勘定科目コード"] = code
        else:
            vals["摘要"] = label

        data = [
            {"range": f"'{sheet}'!{_col_letter(ci)}{row}", "values": [[vals[fn]]]}
            for fn, ci in col_map.items()
            if ci not in prot and fn in vals
        ]

        # O列（エラー詳細）。保護列なら書き込まない。
        if err_col is not None and err_col not in prot:
            data.append(
                {
                    "range": f"'{sheet}'!{_col_letter(err_col)}{row}",
                    "values": [[error_hint]],
                }
            )
        return data

    def _find_reservation_rows(self, reservation_ids: list[str]) -> dict[str, int] | None:
        """予約 ID の処理管理の行番号を、上から最初の一致で調べる（仕様 §10.2）。

        見つからない ID が 1 つでもあれば、待たずにもう 1 回だけ読み直す。
        それでも見つからなければ件数だけをログに出して `None` を返す。
        読みの例外はそのまま上げ、調べた行番号は覚えない。
        """
        rows: dict[str, int] = {}
        for _ in range(2):
            values = self._read_process_log_for_update()
            rows = {}
            for i, row in enumerate(values[1:], start=2):
                if len(row) <= _PL_RESERVATION_ID:
                    continue
                rid = row[_PL_RESERVATION_ID]
                if rid in reservation_ids and rid not in rows:
                    rows[rid] = i
            if all(rid in rows for rid in reservation_ids):
                return rows
        missing = sum(1 for rid in reservation_ids if rid not in rows)
        logger.error(
            f"予約の状態を書けません: 処理管理に予約の行がありません 状態=written 件数={missing}",
            extra={"step": "reservation_status_missing"},
        )
        return None

    # ── 出納帳: 行＋written を 1 回で書く（まとめ） ────────
    def write_rows_and_mark_written(self, writes: list[tuple[int, str, RowWrite]]) -> None:
        """「入力用」の行の値と状態 `written` を同じ 1 回の要求で書く（仕様 §10.2・§5.6）。

        `writes` は (出納帳の行, 予約 ID, 書く中身)。覚えの無い予約 ID は、行の値と
        同じ要求の前に `_find_reservation_rows` で処理管理の行を調べ、1 つでも
        見つからなければ何も書かずに `ReservationStatusError` にする。状態と行の
        値は 1 回の `batchUpdate`（全部書けるか、何も書けないか）。
        """
        self._guard_write()
        if not writes:
            return
        # 知らない kind は、どの要求（読みも）より先に落とす。
        for _row, _rid, write in writes:
            if write.kind not in ("item", "manual"):
                raise ValueError(f"知らない kind: {write.kind}")

        # 行を覚えていない予約 ID だけ、writes の順（同じ ID は 1 回）に調べる。
        # 1 つでも見つからなければ、状態も行の値も 1 つも書かない（A1）。
        remembered = getattr(self, "_reservation_rows", {}) or {}
        unknown: list[str] = []
        for _row, rid, _write in writes:
            if remembered.get(rid) is None and rid not in unknown:
                unknown.append(rid)
        found: dict[str, int] = {}
        if unknown:
            located = self._find_reservation_rows(unknown)
            if located is None:
                raise ReservationStatusError()
            found = located

        # 先頭に、全部の予約 ID の `written` を `writes` の順で（覚えた行・調べた行）。
        # その後ろに `writes` の順で行の値。状態が同じ要求の先頭なら、途中まで
        # 書けて失敗しても期限の後に `recover_stale_written` が書き直せる
        # （二重にならない。M2・§10.2）。
        sheet = self._config.process_log_sheet_name
        data: list[dict] = []
        for _row, rid, _write in writes:
            row_number = remembered.get(rid)
            if row_number is None:
                row_number = found[rid]
            data.append(
                {
                    "range": f"'{sheet}'!F{row_number}",
                    "values": [[ProcessStatus.WRITTEN.value]],
                }
            )
        for row, _rid, write in writes:
            if write.kind == "item":
                data.extend(
                    self._cashbook_row_data(
                        row,
                        write.item,
                        write.file_link,
                        error_detail=write.error_detail,
                    )
                )
            else:
                data.extend(
                    self._manual_entry_row_data(
                        row,
                        write.file_link,
                        write.date_hint,
                        write.error_hint,
                        corrected=write.corrected,
                        short_label=write.short_label,
                        amount=write.amount,
                    )
                )

        if data:
            _execute(
                self._sheets.values().batchUpdate(
                    spreadsheetId=self._spreadsheet_id,
                    body={"valueInputOption": "USER_ENTERED", "data": data},
                ),
                idempotent=True,
                sleep=self._sleep,
            )

    # ── 重複防止 ───────────────────────────────────
    def get_processed_keys(self) -> set[str]:
        values = self._read_process_log_strict()
        keys: set[str] = set()
        for row in values[1:]:
            if len(row) < 6:
                continue
            if row[_PL_STATUS] in _DONE_STATUSES:
                keys.add(f"{row[_PL_FILE_ID]}:{row[_PL_RECEIPT_INDEX]}")
        return keys

    def get_duplicate_candidates(self) -> list[ProcessRecord]:
        """重複を照らす相手（仕様 §6.1）の明細を返す。

        L..Q の欄が埋まっていて、状態が記帳した・記帳中のものだけ。
        `duplicate` の記録は相手にしない（重複の重複を作らない）。
        """
        values = self._read_process_log_strict()
        records: list[ProcessRecord] = []
        for row in values[1:]:
            if len(row) <= _PL_STATUS:
                continue
            status = _plain_cell(row[_PL_STATUS])
            if status not in _DUPLICATE_SOURCE_STATUSES:
                continue

            def cell(index: int) -> str:
                return _plain_cell(row[index]) if index < len(row) else ""

            receipt_date = cell(_PL_RECEIPT_DATE)
            receipt_time = cell(_PL_RECEIPT_TIME)
            amount_text = cell(_PL_AMOUNT)
            vendor = cell(_PL_VENDOR)
            receipt_no = cell(_PL_RECEIPT_NO)
            # 欄が空の古い記録は相手にしない
            if not receipt_date or not amount_text or not vendor:
                continue
            try:
                receipt_index = int(float(cell(_PL_RECEIPT_INDEX)))
            except ValueError:
                continue
            amount = parse_amount_cell(amount_text)
            if amount is None:
                continue

            records.append(
                ProcessRecord(
                    file_id=cell(_PL_FILE_ID),
                    file_name=cell(_PL_FILE_NAME),
                    receipt_index=receipt_index,
                    status=status,
                    details=ReceiptDetails(
                        date=receipt_date,
                        time=receipt_time,
                        amount=amount,
                        vendor=vendor,
                        receipt_no=receipt_no,
                    ),
                    duplicate_of=cell(_PL_DUPLICATE_OF),
                )
            )
        return records

    def _process_record_row(self, record: ProcessRecord) -> tuple[list, bool]:
        """処理管理の 1 行（A..K の 11 個＋L..Q の 6 個）と、L..Q に値があるか。"""
        row = [
            record.file_id,
            record.file_name,
            record.receipt_index,
            record.mime_type,
            record.processed_at,
            record.status,
            record.cashbook_row,
            record.error_message,
            str(record.retryable),
            record.source_folder_id,
            record.reservation_id,
        ]
        details = record.details
        new_cells = [
            _log_cell(details.date),
            _log_cell(details.time),
            _log_cell(details.amount),
            _log_cell(details.vendor),
            _log_cell(details.receipt_no),
            _log_cell(record.duplicate_of),
        ]
        return row + new_cells, any(new_cells)

    def append_process_record(self, record: ProcessRecord) -> None:
        self._guard_write()
        sheet = self._config.process_log_sheet_name
        row, has_details = self._process_record_row(record)
        if has_details:
            # A..K は今までどおり。L..Q は ' 付きの文字列で足す。
            _execute(
                self._sheets.values().append(
                    spreadsheetId=self._spreadsheet_id,
                    range=f"'{sheet}'!A:Q",
                    valueInputOption="USER_ENTERED",
                    insertDataOption="INSERT_ROWS",
                    body={"values": [row]},
                ),
                idempotent=False,
                sleep=self._sleep,
            )
            return
        _execute(
            self._sheets.values().append(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:K",
                valueInputOption="USER_ENTERED",
                insertDataOption="INSERT_ROWS",
                body={"values": [row[:11]]},
            ),
            idempotent=False,
            sleep=self._sleep,
        )

    def append_process_records(self, records: list[ProcessRecord]) -> None:
        """処理管理の行を 1 回の追記にまとめる（仕様 §5.3）。

        空なら何も送らない。L..Q が空の record は `""` を 6 個にして 17 個で送る。
        """
        self._guard_write()
        if not records:
            return
        sheet = self._config.process_log_sheet_name
        values = [self._process_record_row(record)[0] for record in records]
        _execute(
            self._sheets.values().append(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:Q",
                valueInputOption="USER_ENTERED",
                insertDataOption="INSERT_ROWS",
                body={"values": values},
            ),
            idempotent=False,
            sleep=self._sleep,
        )

    # ── AI詳細ログ ─────────────────────────────────
    def _ai_log_row(self, record: AiLogRecord) -> list:
        """AI 詳細ログの 1 行（17 個）。"""
        return [
            record.timestamp,
            record.file_id,
            record.file_name,
            record.receipt_index,
            record.ocr_engine,
            record.ocr_confidence,
            record.date,
            record.amount,
            record.vendor,
            record.description,
            record.account,
            record.tax_category,
            record.corrected_account,
            record.corrected_tax_category,
            record.corrections_applied,
            str(record.needs_review),
            record.memo,
        ]

    def append_ai_log(self, record: AiLogRecord) -> None:
        self._guard_write()
        sheet = self._config.ai_log_sheet_name
        _execute(
            self._sheets.values().append(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:Q",
                valueInputOption="USER_ENTERED",
                insertDataOption="INSERT_ROWS",
                body={"values": [self._ai_log_row(record)]},
            ),
            idempotent=False,
            sleep=self._sleep,
        )

    def append_ai_logs(self, records: list[AiLogRecord]) -> None:
        """AI 詳細ログの行を 1 回の追記にまとめる（仕様 §5.7）。空なら送らない。"""
        self._guard_write()
        if not records:
            return
        sheet = self._config.ai_log_sheet_name
        _execute(
            self._sheets.values().append(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:Q",
                valueInputOption="USER_ENTERED",
                insertDataOption="INSERT_ROWS",
                body={"values": [self._ai_log_row(record) for record in records]},
            ),
            idempotent=False,
            sleep=self._sleep,
        )

    # ── シート初期化 ───────────────────────────────
    def ensure_log_sheets_exist(self, *, write: bool = True) -> None:
        """処理管理・AI詳細ログのタブと見出しを用意する。

        `write=False`（validate / dry_run）では何も書かず、見出しが違えば
        同じように例外にする（D5・D6）。
        """
        meta = _execute(
            self._sheets.get(
                spreadsheetId=self._spreadsheet_id,
                fields="sheets.properties.title",
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        existing = {s["properties"]["title"] for s in meta.get("sheets", [])}
        self._ensure_process_log_sheet(existing, write=write)
        self._ensure_sheet(self._config.ai_log_sheet_name, AI_LOG_HEADERS, existing, write=write)
        # 実行状況（名乗り）タブ。処理管理の確かめより後、マスターの「処理中」より前。
        self._ensure_lock_sheet(existing, write=write)

    def _ensure_lock_sheet(self, existing: set[str], *, write: bool = True) -> None:
        """実行状況タブを用意し、A〜H の見出しを確かめる（仕様 4.5 の 2）。

        タブが無ければ `write` のときだけ作る。1 行目が空なら `write` のときだけ
        見出しを書く。A〜H が決まった並びと違えば、何も書かずに例外（`write=False`
        でも上げる）。
        """
        name = self._config.run_lock_sheet_name
        if name not in existing:
            if not write:
                return
            _execute(
                self._sheets.batchUpdate(
                    spreadsheetId=self._spreadsheet_id,
                    body={"requests": [{"addSheet": {"properties": {"title": name}}}]},
                ),
                idempotent=False,
                sleep=self._sleep,
            )
            self._sheet_id_cache.clear()

        rng = f"'{name}'!A1:{_col_letter(len(RUN_LOCK_HEADERS) - 1)}1"
        r = _execute(
            self._sheets.values().get(
                spreadsheetId=self._spreadsheet_id,
                range=rng,
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        values = r.get("values") or []
        actual = [
            str(value).strip() if value is not None else ""
            for value in (values[0] if values else [])
        ]
        if not any(actual):
            if not write:
                return
            _execute(
                self._sheets.values().update(
                    spreadsheetId=self._spreadsheet_id,
                    range=rng,
                    valueInputOption="RAW",
                    body={"values": [RUN_LOCK_HEADERS]},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
            return

        padded = actual[: len(RUN_LOCK_HEADERS)]
        padded += [""] * (len(RUN_LOCK_HEADERS) - len(padded))
        if padded != RUN_LOCK_HEADERS:
            raise RunLockHeaderError(RUN_LOCK_HEADERS, padded)

    # ── 実行状況（名乗り）タブ ─────────────────────────
    def read_lock_rows(self) -> list[list[str]]:
        """実行状況の A:H を読む（1 行目は見出し）。"""
        sheet = self._config.run_lock_sheet_name
        r = _execute(
            self._sheets.values().get(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:H",
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        return r.get("values", [])

    def append_lock_row(self, values: list[str]) -> int | None:
        """名乗りの行を 1 行だけ追記する（送り直さない）。追記した行番号を返す。"""
        sheet = self._config.run_lock_sheet_name
        result = _execute(
            self._sheets.values().append(
                spreadsheetId=self._spreadsheet_id,
                range=f"'{sheet}'!A:H",
                valueInputOption="RAW",
                insertDataOption="INSERT_ROWS",
                body={"values": [list(values)]},
            ),
            idempotent=False,
            sleep=self._sleep,
        )
        return _row_number_from_updated_range(result)

    def update_lock_row(
        self,
        row_number: int,
        *,
        heartbeat_at: str,
        state: str | None = None,
        summary: str | None = None,
        finished_at: str | None = None,
    ) -> None:
        """自分の行の E〜H だけを書く（A〜D は書き換えない。RAW）。"""
        sheet = self._config.run_lock_sheet_name
        data = [
            {"range": f"'{sheet}'!E{row_number}", "values": [[heartbeat_at]]},
        ]
        if state is not None:
            data.append({"range": f"'{sheet}'!F{row_number}", "values": [[state]]})
        if summary is not None:
            data.append({"range": f"'{sheet}'!G{row_number}", "values": [[summary]]})
        if finished_at is not None:
            data.append({"range": f"'{sheet}'!H{row_number}", "values": [[finished_at]]})
        _execute(
            self._sheets.values().batchUpdate(
                spreadsheetId=self._spreadsheet_id,
                body={"valueInputOption": "RAW", "data": data},
            ),
            idempotent=True,
            sleep=self._sleep,
        )

    def _ensure_process_log_sheet(self, existing: set[str], *, write: bool = True) -> None:
        """処理管理タブを用意し、L..Q の見出しを確かめる（仕様 §6.4・D6）。

        L1 から右が空なら見出しを足す。違う見出しがあれば何も書かずに例外。
        `write=False` では足さずに確かめるだけ。
        """
        name = self._config.process_log_sheet_name
        if name not in existing:
            if not write:
                return
            _execute(
                self._sheets.batchUpdate(
                    spreadsheetId=self._spreadsheet_id,
                    body={"requests": [{"addSheet": {"properties": {"title": name}}}]},
                ),
                idempotent=False,
                sleep=self._sleep,
            )
            self._sheet_id_cache.clear()

        rng = f"'{name}'!A1:{_col_letter(len(PROCESS_LOG_HEADERS) - 1)}1"
        r = _execute(
            self._sheets.values().get(
                spreadsheetId=self._spreadsheet_id,
                range=rng,
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        values = r.get("values") or []
        actual = list(values[0]) if values else []
        if not actual:
            if not write:
                return
            _execute(
                self._sheets.values().update(
                    spreadsheetId=self._spreadsheet_id,
                    range=rng,
                    valueInputOption="RAW",
                    body={"values": [PROCESS_LOG_HEADERS]},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
            return

        expected_tail = PROCESS_LOG_HEADERS[_PL_RECEIPT_DATE:]
        actual_tail = [
            str(value).strip() if value is not None else "" for value in actual[_PL_RECEIPT_DATE:]
        ]
        actual_tail += [""] * (len(expected_tail) - len(actual_tail))
        if not any(actual_tail):
            if not write:
                return
            tail_range = (
                f"'{name}'!{_col_letter(_PL_RECEIPT_DATE)}1:"
                f"{_col_letter(len(PROCESS_LOG_HEADERS) - 1)}1"
            )
            _execute(
                self._sheets.values().update(
                    spreadsheetId=self._spreadsheet_id,
                    range=tail_range,
                    valueInputOption="RAW",
                    body={"values": [expected_tail]},
                ),
                idempotent=True,
                sleep=self._sleep,
            )
            return
        if actual_tail != expected_tail:
            raise ProcessLogHeaderError(expected_tail, actual_tail)

    def _ensure_sheet(
        self,
        name: str,
        headers: list[str],
        existing: set[str],
        *,
        write: bool = True,
    ) -> None:
        if name not in existing:
            if not write:
                return
            _execute(
                self._sheets.batchUpdate(
                    spreadsheetId=self._spreadsheet_id,
                    body={"requests": [{"addSheet": {"properties": {"title": name}}}]},
                ),
                idempotent=False,
                sleep=self._sleep,
            )
            self._sheet_id_cache.clear()
        rng = f"'{name}'!A1:{_col_letter(len(headers) - 1)}1"
        r = _execute(
            self._sheets.values().get(
                spreadsheetId=self._spreadsheet_id,
                range=rng,
            ),
            idempotent=True,
            sleep=self._sleep,
        )
        if r.get("values") or not write:
            return
        _execute(
            self._sheets.values().update(
                spreadsheetId=self._spreadsheet_id,
                range=rng,
                valueInputOption="RAW",
                body={"values": [headers]},
            ),
            idempotent=True,
            sleep=self._sleep,
        )


def _row_number_from_updated_range(result) -> int | None:
    """`values.append` の返事から、追記した最初の行番号を取る（取れなければ None）。"""
    if not isinstance(result, dict):
        return None
    updates = result.get("updates")
    if not isinstance(updates, dict):
        return None
    updated_range = updates.get("updatedRange")
    if not isinstance(updated_range, str):
        return None
    match = re.search(r"![A-Za-z]+(\d+)", updated_range)
    if match is None:
        return None
    return int(match.group(1))


def _col_letter(index: int) -> str:
    result = ""
    while True:
        result = chr(65 + index % 26) + result
        index = index // 26 - 1
        if index < 0:
            break
    return result
