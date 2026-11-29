"""まとめ書きの計画（仕様 docs/spec_speed_phase2.md §6）。

型だけを置く。判定のコードは `manager.py` に置く。
"""

from dataclasses import dataclass, field

from src.models import AiLogRecord, DriveFile, ProcessRecord, ReceiptDetails
from src.processing.duplicates import ReceiptSource
from src.processing.reading import FileReading
from src.sheets.client import RowWrite


@dataclass
class PlannedRow:
    """予約して書く 1 行。"""

    receipt_index: int  # 明細の番号。ファイル単位の要手入力は -1
    write: RowWrite  # 「入力用」に書く中身（行番号は予約の後に決まる）
    ai_log: AiLogRecord | None  # AI 詳細ログの 1 行。ファイル単位の要手入力は None
    final_status: str  # success / low_confidence / manual_entry
    details: ReceiptDetails  # 予約の追記の L..P


@dataclass
class FilePlan:
    file: DriveFile  # reading.file（ダウンロードした実体）
    reading: FileReading
    has_marks: bool
    wait_ms: int
    plan_ms: int = 0  # 計画を作るのに掛かった時間
    rows: list[PlannedRow] = field(default_factory=list)
    duplicate_records: list[ProcessRecord] = field(default_factory=list)  # 状態 duplicate
    cross_file: dict[int, ReceiptSource] = field(default_factory=dict)  # 重複で外した明細 → 元
    item_count: int = 0  # 使う明細の数（len(items)）
    skipped: int = 0  # 今の result.skipped と同じ値
