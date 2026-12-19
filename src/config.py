"""
アプリケーション設定
現金自動記帳マスター起点の複数顧客処理に対応。
"""

import os
import re
import uuid
from dataclasses import dataclass, field


# ── マスターシートの列インデックス (0-indexed) ─────────────
@dataclass(frozen=True)
class MasterColumns:
    """現金自動記帳マスターの列定義"""

    customer_name: int = 0  # A列: 顧客名
    staff: int = 1  # B列: 担当者
    entry_type: int = 2  # C列: 記帳区分
    folder_url: int = 3  # D列: フォルダURL
    status: int = 5  # F列: 状態
    sheet_url: int = 6  # G列: シートリンク
    category: int = 7  # H列: 種別（個人/法人）
    last_processed: int = 8  # I列: 最終処理日時


@dataclass(frozen=True)
class MasterConfig:
    """マスターシート関連設定"""

    spreadsheet_id: str = ""
    sheet_name: str = "シート1"
    data_start_row: int = 2  # ヘッダー行の次
    target_entry_type: str = "当方記帳"  # 処理対象の記帳区分
    columns: MasterColumns = field(default_factory=MasterColumns)


@dataclass(frozen=True)
class TemplateConfig:
    """テンプレート・出力先設定"""

    individual_template_id: str = ""  # 個人用テンプレート
    corporate_template_id: str = ""  # 法人用テンプレート
    output_folder_id: str = ""  # 出納帳の保存先フォルダ


@dataclass(frozen=True)
class DriveConfig:
    supported_mime_types: tuple[str, ...] = (
        "image/jpeg",
        "image/png",
        "application/pdf",
    )
    # このプレフィックスで始まるファイル名は list_files で除外する
    # （既に処理済みで人手で印をつけたファイル等を再処理しない）
    excluded_file_name_prefixes: tuple[str, ...] = ("[済]", "【済】", "【重複】")


@dataclass(frozen=True)
class SheetsConfig:
    """各顧客の出納帳スプレッドシートへの書き込み設定"""

    # 記帳対象タブ名（固定、既定: 入力用）。スプレッドシートのファイル名とは別。
    cashbook_sheet_name: str = "入力用"
    process_log_sheet_name: str = "処理管理"
    ai_log_sheet_name: str = "AI詳細ログ"
    # 同じ出納帳を 2 つの実行が同時に記帳しないための名乗りタブ（仕様 4.3）
    run_lock_sheet_name: str = "実行状況"

    # 実シートの列構成に合わせたマッピング (0-indexed)
    #   A(0) = ファイルリンク
    #   B(1) = 日付
    #   C(2) = 勘定科目コード（account_code_map で変換可能な時だけ書く）
    #   D(3) = 既存数式列 → protected
    #   F(5) = 取引先
    #   G(6) = 税区分
    #   K(10) = 摘要
    #   M(12) = 支出金額（= 支払い）
    #   N(13) = 既存数式列 → protected
    #   O(14) = エラー詳細（manual_entry 時のみ、error_detail_column 参照）
    cashbook_column_map: dict[str, int] = field(
        default_factory=lambda: {
            "ファイルリンク": 0,  # A列
            "日付": 1,  # B列
            "勘定科目コード": 2,  # C列（条件付き書き込み）
            "取引先": 5,  # F列
            "税区分": 6,  # G列
            "摘要": 10,  # K列
            "支出金額": 12,  # M列（= 支払い）
        }
    )

    # 勘定科目コード参照表（記帳対象タブ内、Q:R 列）。
    # AI が抽出した勘定科目名が `account_name_column` (R列) の値に一致した行の
    # `account_code_column` (Q列) の値を C列へ書き込む。
    # 一致する行がなければ C列は書き込まない（既存値/数式を保護）。
    account_code_column: int = 16  # Q列
    account_name_column: int = 17  # R列
    account_table_start_row: int = 1  # 1-indexed

    # 勘定科目名の別名辞書（AI出力→R列の正規名）。
    # Q:R 参照の前に正規化し、表記揺れを吸収する。
    # 例: AI が「接待交際費」を返し、R列は「交際費」しかない → 「交際費」で引ける
    account_alias_map: dict[str, str] = field(
        default_factory=lambda: {
            # 交際費系
            "接待交際費": "交際費",
            "接待費": "交際費",
            # 交通費系
            "旅費": "旅費交通費",
            "交通費": "旅費交通費",
            # 車両費系
            "燃料費": "車両費",
            "ガソリン代": "車両費",
            "車検費用": "車両費",
            "車検代": "車両費",
            # 通信費系
            "通信運搬費": "通信費",
            # 消耗品費系
            "事務用品費": "消耗品費",
            "事務消耗品費": "消耗品費",
            # 租税公課系
            "印紙代": "租税公課",
            "印紙税": "租税公課",
            # 会議費系
            "会議費用": "会議費",
        }
    )

    occupied_check_columns: tuple[int, ...] = (0, 1, 2)
    cashbook_data_start_row: int = 5
    protected_columns: tuple[int, ...] = (3, 13)
    formula_copy_columns: tuple[int, ...] = (3, 13)

    # 要手入力行のエラー詳細を書き込む列 (0-indexed、既定: O列=14)
    # 短文ラベル「※要手入力」は K列（摘要）に入れ、長文エラーはこの列に入れる
    error_detail_column: int = 14


@dataclass(frozen=True)
class OcrConfig:
    engine: str = "vision"
    # フォールバック OCR エンジン名（None なら無効）。
    # primary が低 confidence の時に追加で呼ばれる。
    fallback_engine: str | None = None
    # primary の confidence がこの値未満なら fallback を試す
    fallback_confidence_threshold: float = 0.6
    max_pdf_pages: int = 30


# もう 1 人の読み手（形 B）の既定の型。AI_SECOND_READER が無い・空のとき使う。
DEFAULT_SECOND_READER_MODEL = "gemini-3.8-flash"
# 主ともう 1 人の読み手の出力の上限（考える分を含む）。型の上限は 65,536（2026-12-19 公式）。
DEFAULT_AI_MAX_TOKENS = 32768
AI_MAX_TOKENS_LIMIT = 65536


@dataclass(frozen=True)
class AiConfig:
    engine: str = "gemini"
    model: str = "gemini-3.5-flash-lite"
    max_tokens: int = DEFAULT_AI_MAX_TOKENS
    confidence_threshold: float = 0.7
    # 金額検証 NG（digit_inflation / missing_in_ocr）の時に
    # Gemini multimodal で画像/PDF から再抽出するか
    enable_amount_validation_retry: bool = True
    # AI 抽出が 0 明細 / parse_error だった時に
    # Gemini multimodal で画像/PDF から再抽出するか
    enable_extraction_retry: bool = True
    # None なら temperature を送らない（既定は今までどおり 0.1）
    temperature: float | None = 0.1
    # None なら thinking_config を送らない
    thinking_level: str | None = "low"
    # None なら http_options を渡さない（1 回の呼び出しの待ち時間の上限）
    request_timeout_seconds: int | None = None
    # 指示文の版（"v1" | "v2" | "v3"）
    prompt_version: str = "v3"
    # 読み取りの流れ（"text_first" | "dual"）。dual では画像からと文字からの
    # 両方を読み、合った明細だけを自動で書く
    flow: str = "dual"
    # もう 1 人の読み手（形 B）。None なら使わない（AI_SECOND_READER=none）。
    # 値は gemini- で始まる型名。AI_MODEL と同じ型は使えない。
    second_reader_model: str | None = DEFAULT_SECOND_READER_MODEL
    # もう 1 人の考える量。None なら thinking_config を送らない。
    second_reader_thinking_level: str | None = "low"
    # PDF を読むときの細かさ（"low" | "medium" | "high"）。None なら送らない（既定）。
    pdf_media_resolution: str | None = None


@dataclass(frozen=True)
class RuntimeConfig:
    """Apps Script のメニュー / 手動実行から渡される実行モード。

    run_mode:
      - "prod": 通常本番（実書き込み + 【済】付与）
      - "validate": シミュレーション（書き込みなし、結果ログのみ）
    target_scope:
      - "all": 全顧客（マスター全行）
      - "selected": マスター指定行の1顧客のみ
      - "direct": マスターを読まず、渡された 1 フォルダと 1 出納帳だけを記帳する
    target_row:
      - target_scope = "selected" のとき必須。マスターシート上の行番号 (1-indexed)
    target_folder_id / target_cashbook_id / run_request_id:
      - target_scope = "direct" のとき必須
    target_label:
      - direct のとき任意。ログ用（顧客 ID。名前は入れない）
    """

    run_mode: str = "prod"  # "prod" | "validate" | "compare"
    target_scope: str = "all"  # "all" | "selected" | "direct"
    target_row: int | None = None
    target_folder_id: str = ""
    target_cashbook_id: str = ""
    target_label: str = ""
    run_request_id: str = ""
    # Cloud Run が入れる実行の名前。無ければ起動時に作った `local-<uuid4>`
    # （名乗りは空の execution を受け付けない。仕様 4.6 の 5）。
    execution_name: str = field(default_factory=lambda: f"local-{uuid.uuid4()}")

    @property
    def is_validate(self) -> bool:
        return self.run_mode == "validate"

    @property
    def is_compare(self) -> bool:
        return self.run_mode == "compare"

    @property
    def is_selected(self) -> bool:
        return self.target_scope == "selected"

    @property
    def is_direct(self) -> bool:
        return self.target_scope == "direct"


@dataclass(frozen=True)
class AppConfig:
    master: MasterConfig
    template: TemplateConfig
    drive: DriveConfig
    sheets: SheetsConfig
    ocr: OcrConfig
    ai: AiConfig
    google_credentials_path: str | None = None
    gemini_api_key: str | None = None
    # 比較のもう 1 人の読み手だけが使う（本番では読まない・使わない）
    anthropic_api_key: str | None = None
    openai_api_key: str | None = None
    dry_run: bool = False
    log_level: str = "INFO"
    reservation_ttl_minutes: int = 30
    runtime: RuntimeConfig = field(default_factory=RuntimeConfig)
    read_workers: int = 1  # 読みの並行の本数（1〜8。§4）
    write_group_files: int = 1  # 書き込みをまとめるファイル数（1〜20。§4）


def _parse_int_tuple(env_value: str | None, default: tuple[int, ...]) -> tuple[int, ...]:
    if not env_value:
        return default
    return tuple(int(x.strip()) for x in env_value.split(","))


def _parse_str_tuple(env_value: str | None, default: tuple[str, ...]) -> tuple[str, ...]:
    if not env_value:
        return default
    return tuple(s.strip() for s in env_value.split(",") if s.strip())


def _execution_name() -> str:
    """実行の名前。Cloud Run の `CLOUD_RUN_EXECUTION`、無ければ `local-<uuid4>`。

    `CLOUD_RUN_TASK_INDEX` があれば `<実行>:<番号>` にする（仕様 4.6 の 5）。
    """
    raw = os.environ.get("CLOUD_RUN_EXECUTION", "").strip()
    name = raw if raw else f"local-{uuid.uuid4()}"
    index = os.environ.get("CLOUD_RUN_TASK_INDEX", "").strip()
    if index:
        return f"{name}:{index}"
    return name


# direct の ID・要求 ID・ラベルの形（仕様 4.1 の 2）
_DIRECT_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{10,100}$")
_DIRECT_REQUEST_ID_PATTERN = re.compile(r"^[0-9a-f-]{36}$")
_DIRECT_LABEL_PATTERN = re.compile(r"^[A-Za-z0-9_-]{0,40}$")


def _build_runtime_config() -> RuntimeConfig:
    """Apps Script / Cloud Run から override される実行モード env を読み込む。
    値の妥当性はここで確かめる。誤った値は ValueError（main が終了コード 1 にする）。
    新しい変数の値そのものは例外の文に入れない（名前だけ）。
    """
    raw_mode = os.environ.get("RUN_MODE", "prod").strip().lower() or "prod"
    raw_scope = os.environ.get("TARGET_SCOPE", "all").strip().lower() or "all"
    raw_row = os.environ.get("TARGET_ROW", "").strip()
    execution_name = _execution_name()

    if raw_mode not in ("prod", "validate", "compare"):
        raise ValueError("RUN_MODE は 'prod' / 'validate' / 'compare' のいずれか")
    if raw_mode == "compare":
        # TARGET_SCOPE / TARGET_ROW / direct の変数は比較では見ない（値があっても無視する）
        return RuntimeConfig(
            run_mode="compare",
            target_scope="all",
            target_row=None,
            execution_name=execution_name,
        )
    if raw_scope not in ("all", "selected", "direct"):
        raise ValueError("TARGET_SCOPE は 'all' / 'selected' / 'direct' のいずれか")

    raw_folder = os.environ.get("TARGET_FOLDER_ID", "").strip()
    raw_cashbook = os.environ.get("TARGET_CASHBOOK_ID", "").strip()
    raw_label = os.environ.get("TARGET_LABEL", "").strip()
    raw_request = os.environ.get("RUN_REQUEST_ID", "").strip()

    if raw_scope == "direct":
        # ルール 2: 必須 3 つと形
        if not raw_folder:
            raise ValueError("TARGET_SCOPE=direct のとき TARGET_FOLDER_ID は必須です")
        if not raw_cashbook:
            raise ValueError("TARGET_SCOPE=direct のとき TARGET_CASHBOOK_ID は必須です")
        if not raw_request:
            raise ValueError("TARGET_SCOPE=direct のとき RUN_REQUEST_ID は必須です")
        if not _DIRECT_ID_PATTERN.fullmatch(raw_folder):
            raise ValueError("TARGET_FOLDER_ID の形が正しくありません")
        if not _DIRECT_ID_PATTERN.fullmatch(raw_cashbook):
            raise ValueError("TARGET_CASHBOOK_ID の形が正しくありません")
        if not _DIRECT_REQUEST_ID_PATTERN.fullmatch(raw_request):
            raise ValueError("RUN_REQUEST_ID の形が正しくありません")
        if not _DIRECT_LABEL_PATTERN.fullmatch(raw_label):
            raise ValueError("TARGET_LABEL の形が正しくありません")
        # ルール 3: 行番号と混ぜない
        if raw_row:
            raise ValueError("TARGET_SCOPE=direct のとき TARGET_ROW は指定できません")

        return RuntimeConfig(
            run_mode=raw_mode,
            target_scope=raw_scope,
            target_row=None,
            target_folder_id=raw_folder,
            target_cashbook_id=raw_cashbook,
            target_label=raw_label,
            run_request_id=raw_request,
            execution_name=execution_name,
        )

    # ルール 4: direct でないのに ID があると、渡し間違いで全顧客が動く
    if raw_folder or raw_cashbook:
        raise ValueError(
            "TARGET_SCOPE が direct でないとき "
            "TARGET_FOLDER_ID / TARGET_CASHBOOK_ID は指定できません"
        )

    target_row: int | None = None
    if raw_row:
        try:
            target_row = int(raw_row)
        except ValueError as e:
            raise ValueError(
                f"TARGET_ROW は整数文字列でなければなりません (received={raw_row!r})"
            ) from e

    if raw_scope == "selected":
        if target_row is None:
            raise ValueError("TARGET_SCOPE=selected のとき TARGET_ROW は必須です")
        if target_row < 1:
            raise ValueError(f"TARGET_ROW は 1 以上でなければなりません (received={target_row})")

    return RuntimeConfig(
        run_mode=raw_mode,
        target_scope=raw_scope,
        target_row=target_row,
        execution_name=execution_name,
    )


THINKING_LEVELS = ("minimal", "low", "medium", "high")
PROMPT_VERSIONS = ("v1", "v2", "v3")
AI_FLOWS = ("text_first", "dual")
PDF_MEDIA_RESOLUTIONS = ("low", "medium", "high")


def _parse_ai_temperature(raw: str | None) -> float | None:
    if raw is None or not raw.strip():
        return 0.1
    if raw.strip().lower() == "none":
        return None
    try:
        return float(raw)
    except ValueError as e:
        raise ValueError(
            f"AI_TEMPERATURE は数値か 'none' でなければなりません (received={raw!r})"
        ) from e


def _parse_ai_thinking_level(raw: str | None) -> str | None:
    if raw is None or not raw.strip():
        return "low"
    value = raw.strip().lower()
    if value == "none":
        return None
    if value not in THINKING_LEVELS:
        raise ValueError(
            f"AI_THINKING_LEVEL は {' / '.join(THINKING_LEVELS)} / none のいずれか "
            f"(received={raw!r})"
        )
    return value


def _parse_ai_prompt_version(raw: str | None) -> str:
    if raw is None or not raw.strip():
        return "v3"
    value = raw.strip().lower()
    if value not in PROMPT_VERSIONS:
        raise ValueError(f"AI_PROMPT_VERSION は 'v1' / 'v2' / 'v3' のいずれか (received={raw!r})")
    return value


def _parse_ai_flow(raw: str | None) -> str:
    if raw is None or not raw.strip():
        return "dual"
    value = raw.strip().lower()
    if value not in AI_FLOWS:
        raise ValueError(f"AI_FLOW は 'text_first' / 'dual' のいずれか (received={raw!r})")
    return value


_SECOND_READER_MODEL_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def _normalized_model_name(model: str) -> str:
    """同じ型かどうかを比べるための形（前後の空白・大文字小文字・頭の `models/`）。

    比べるときだけ使う。設定に入る型名は書かれたまま。
    """
    text = str(model).strip().lower()
    if text.startswith("models/"):
        text = text[len("models/") :]
    return text


def _parse_ai_second_reader(
    raw: str | None,
    *,
    ai_model: str,
    default_thinking: str | None,
) -> tuple[str | None, str | None]:
    """`AI_SECOND_READER` を (型名, 考える量) にする。none は (None, None)。

    無し・空は既定の型（`gemini-3.8-flash`）で、考える量は `AI_THINKING_LEVEL` の値。
    型名は `gemini-` で始まり `AI_MODEL` と違うこと。`@` が無ければ考える量は
    `AI_THINKING_LEVEL` の値。誤った値は ValueError（main が終了コード 1 にする）。
    """
    if raw is None or not raw.strip():
        value = DEFAULT_SECOND_READER_MODEL
    else:
        value = raw.strip()
        if value.lower() == "none":
            return None, None

    model_raw, separator, thinking_raw = value.partition("@")
    model = model_raw.strip()
    if not _SECOND_READER_MODEL_PATTERN.fullmatch(model) or not model.startswith("gemini-"):
        raise ValueError("AI_SECOND_READER の型名は gemini- で始めてください")
    if _normalized_model_name(model) == _normalized_model_name(ai_model):
        raise ValueError("AI_SECOND_READER には AI_MODEL と別の型を書いてください")

    if not separator:
        return model, default_thinking

    thinking_value = thinking_raw.strip().lower()
    if thinking_value == "none":
        return model, None
    if thinking_value not in THINKING_LEVELS:
        raise ValueError(
            "AI_SECOND_READER の考える量は "
            f"{' / '.join(THINKING_LEVELS)} / none のいずれか (received={thinking_raw!r})"
        )
    return model, thinking_value


def _parse_ai_max_tokens(raw: str | None) -> int:
    """AI_MAX_TOKENS。無い・空は 32768。1〜65536 の整数だけ。"""
    if raw is None or not raw.strip():
        return DEFAULT_AI_MAX_TOKENS
    try:
        value = int(raw.strip())
    except ValueError as e:
        raise ValueError(
            f"AI_MAX_TOKENS は 1〜{AI_MAX_TOKENS_LIMIT} の整数でなければなりません "
            f"(received={raw!r})"
        ) from e
    if not 1 <= value <= AI_MAX_TOKENS_LIMIT:
        raise ValueError(
            f"AI_MAX_TOKENS は 1〜{AI_MAX_TOKENS_LIMIT} の整数でなければなりません "
            f"(received={raw!r})"
        )
    return value


def _parse_ai_pdf_media_resolution(raw: str | None) -> str | None:
    """AI_PDF_MEDIA_RESOLUTION。無い・空・none は None。

    low / medium / high（大文字小文字を問わない）。
    """
    if raw is None or not raw.strip():
        return None
    value = raw.strip().lower()
    if value == "none":
        return None
    if value not in PDF_MEDIA_RESOLUTIONS:
        raise ValueError(
            f"AI_PDF_MEDIA_RESOLUTION は low / medium / high / none のいずれか (received={raw!r})"
        )
    return value


def _parse_ocr_max_pdf_pages(raw: str | None, *, is_compare: bool) -> int:
    """OCR_MAX_PDF_PAGES。無い・空は 30（比較では今までの 5）。1〜200 の整数だけ。"""
    if raw is None or not raw.strip():
        return 5 if is_compare else 30
    try:
        value = int(raw.strip())
    except ValueError as e:
        raise ValueError(
            f"OCR_MAX_PDF_PAGES は 1〜200 の整数でなければなりません (received={raw!r})"
        ) from e
    if not 1 <= value <= 200:
        raise ValueError(
            f"OCR_MAX_PDF_PAGES は 1〜200 の整数でなければなりません (received={raw!r})"
        )
    return value


def _parse_ai_request_timeout(raw: str | None) -> int | None:
    if raw is None or not raw.strip():
        return None
    try:
        value = int(raw)
    except ValueError as e:
        raise ValueError(
            f"AI_REQUEST_TIMEOUT_SECONDS は正の整数でなければなりません (received={raw!r})"
        ) from e
    if value <= 0:
        raise ValueError(
            f"AI_REQUEST_TIMEOUT_SECONDS は正の整数でなければなりません (received={raw!r})"
        )
    return value


def _parse_read_workers(raw: str | None) -> int:
    """READ_WORKERS を 1〜8 の整数にする。無し・空は 4。"""
    if raw is None or not raw.strip():
        return 4
    try:
        value = int(raw)
    except ValueError as e:
        raise ValueError(
            f"READ_WORKERS は 1〜8 の整数でなければなりません (received={raw!r})"
        ) from e
    if not 1 <= value <= 8:
        raise ValueError(f"READ_WORKERS は 1〜8 の整数でなければなりません (received={raw!r})")
    return value


def _parse_write_group_files(raw: str | None) -> int:
    """WRITE_GROUP_FILES を 1〜20 の整数にする。無し・空は 10。"""
    if raw is None or not raw.strip():
        return 10
    try:
        value = int(raw)
    except ValueError as e:
        raise ValueError(
            f"WRITE_GROUP_FILES は 1〜20 の整数でなければなりません (received={raw!r})"
        ) from e
    if not 1 <= value <= 20:
        raise ValueError(
            f"WRITE_GROUP_FILES は 1〜20 の整数でなければなりません (received={raw!r})"
        )
    return value


def load_config() -> AppConfig:
    import json

    column_map_default = SheetsConfig().cashbook_column_map
    column_map_env = os.environ.get("CASHBOOK_COLUMN_MAP")
    if column_map_env:
        column_map_default = json.loads(column_map_env)

    alias_map_default = SheetsConfig().account_alias_map
    alias_map_env = os.environ.get("CASHBOOK_ACCOUNT_ALIAS_MAP")
    if alias_map_env:
        alias_map_default = json.loads(alias_map_env)

    runtime = _build_runtime_config()

    ai_model = os.environ.get("AI_MODEL", "gemini-3.5-flash-lite")
    ai_thinking_level = _parse_ai_thinking_level(os.environ.get("AI_THINKING_LEVEL"))
    # 比較（RUN_MODE=compare）では AI_SECOND_READER を読まない・使わない（§4）
    if runtime.is_compare:
        second_reader_model, second_reader_thinking_level = None, None
    else:
        second_reader_model, second_reader_thinking_level = _parse_ai_second_reader(
            os.environ.get("AI_SECOND_READER"),
            ai_model=ai_model,
            default_thinking=ai_thinking_level,
        )

    return AppConfig(
        master=MasterConfig(
            spreadsheet_id=os.environ.get("MASTER_SPREADSHEET_ID", ""),
            sheet_name=os.environ.get("MASTER_SHEET_NAME", "シート1"),
            data_start_row=int(os.environ.get("MASTER_DATA_START_ROW", "2")),
            target_entry_type=os.environ.get("MASTER_TARGET_ENTRY_TYPE", "当方記帳"),
        ),
        template=TemplateConfig(
            individual_template_id=os.environ.get("INDIVIDUAL_TEMPLATE_SPREADSHEET_ID", ""),
            corporate_template_id=os.environ.get("CORPORATE_TEMPLATE_SPREADSHEET_ID", ""),
            output_folder_id=os.environ.get("CASHBOOK_OUTPUT_FOLDER_ID", ""),
        ),
        drive=DriveConfig(
            excluded_file_name_prefixes=_parse_str_tuple(
                os.environ.get("EXCLUDED_FILE_NAME_PREFIXES"),
                DriveConfig().excluded_file_name_prefixes,
            ),
        ),
        sheets=SheetsConfig(
            cashbook_sheet_name=os.environ.get("CASHBOOK_SHEET_NAME", "入力用"),
            process_log_sheet_name=os.environ.get("PROCESS_LOG_SHEET_NAME", "処理管理"),
            ai_log_sheet_name=os.environ.get("AI_LOG_SHEET_NAME", "AI詳細ログ"),
            cashbook_column_map=column_map_default,
            account_code_column=int(
                os.environ.get(
                    "CASHBOOK_ACCOUNT_CODE_COLUMN",
                    str(SheetsConfig().account_code_column),
                )
            ),
            account_name_column=int(
                os.environ.get(
                    "CASHBOOK_ACCOUNT_NAME_COLUMN",
                    str(SheetsConfig().account_name_column),
                )
            ),
            account_table_start_row=int(
                os.environ.get(
                    "CASHBOOK_ACCOUNT_TABLE_START_ROW",
                    str(SheetsConfig().account_table_start_row),
                )
            ),
            account_alias_map=alias_map_default,
            occupied_check_columns=_parse_int_tuple(
                os.environ.get("CASHBOOK_OCCUPIED_CHECK_COLUMNS"),
                SheetsConfig().occupied_check_columns,
            ),
            cashbook_data_start_row=int(os.environ.get("CASHBOOK_DATA_START_ROW", "5")),
            protected_columns=_parse_int_tuple(
                os.environ.get("CASHBOOK_PROTECTED_COLUMNS"),
                SheetsConfig().protected_columns,
            ),
            formula_copy_columns=_parse_int_tuple(
                os.environ.get("CASHBOOK_FORMULA_COPY_COLUMNS"),
                SheetsConfig().formula_copy_columns,
            ),
            error_detail_column=int(
                os.environ.get(
                    "CASHBOOK_ERROR_DETAIL_COLUMN",
                    str(SheetsConfig().error_detail_column),
                )
            ),
        ),
        ocr=OcrConfig(
            engine=os.environ.get("OCR_ENGINE", "vision"),
            fallback_engine=os.environ.get("OCR_FALLBACK_ENGINE") or None,
            fallback_confidence_threshold=float(
                os.environ.get("OCR_FALLBACK_CONFIDENCE_THRESHOLD", "0.6")
            ),
            max_pdf_pages=_parse_ocr_max_pdf_pages(
                os.environ.get("OCR_MAX_PDF_PAGES"), is_compare=runtime.is_compare
            ),
        ),
        ai=AiConfig(
            engine=os.environ.get("AI_ENGINE", "gemini"),
            model=ai_model,
            max_tokens=_parse_ai_max_tokens(os.environ.get("AI_MAX_TOKENS")),
            confidence_threshold=float(os.environ.get("AI_CONFIDENCE_THRESHOLD", "0.7")),
            enable_amount_validation_retry=os.environ.get(
                "ENABLE_AMOUNT_VALIDATION_RETRY", "true"
            ).lower()
            == "true",
            enable_extraction_retry=os.environ.get("ENABLE_EXTRACTION_RETRY", "true").lower()
            == "true",
            temperature=_parse_ai_temperature(os.environ.get("AI_TEMPERATURE")),
            thinking_level=ai_thinking_level,
            request_timeout_seconds=_parse_ai_request_timeout(
                os.environ.get("AI_REQUEST_TIMEOUT_SECONDS")
            ),
            prompt_version=_parse_ai_prompt_version(os.environ.get("AI_PROMPT_VERSION")),
            flow=_parse_ai_flow(os.environ.get("AI_FLOW")),
            second_reader_model=second_reader_model,
            second_reader_thinking_level=second_reader_thinking_level,
            # 比較（RUN_MODE=compare）では読まない・検査しない（§5.3）。
            pdf_media_resolution=(
                None
                if runtime.is_compare
                else _parse_ai_pdf_media_resolution(os.environ.get("AI_PDF_MEDIA_RESOLUTION"))
            ),
        ),
        google_credentials_path=os.environ.get("GOOGLE_APPLICATION_CREDENTIALS"),
        gemini_api_key=os.environ.get("GEMINI_API_KEY"),
        anthropic_api_key=os.environ.get("ANTHROPIC_API_KEY"),
        openai_api_key=os.environ.get("OPENAI_API_KEY"),
        # validate モードは内部的に dry_run を強制 ON にする
        dry_run=runtime.is_validate or os.environ.get("DRY_RUN", "false").lower() == "true",
        log_level=os.environ.get("LOG_LEVEL", "INFO"),
        reservation_ttl_minutes=int(os.environ.get("RESERVATION_TTL_MINUTES", "30")),
        runtime=runtime,
        # 比較（RUN_MODE=compare）では読まない・検査しない（§4.1）。
        read_workers=(
            1 if runtime.is_compare else _parse_read_workers(os.environ.get("READ_WORKERS"))
        ),
        # 比較（RUN_MODE=compare）では読まない・検査しない（§4.1）。
        write_group_files=(
            1
            if runtime.is_compare
            else _parse_write_group_files(os.environ.get("WRITE_GROUP_FILES"))
        ),
    )
