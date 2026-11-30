"""`TARGET_SCOPE=direct` の入口（仕様 4.2）。

マスターの代わりに、渡された 1 フォルダと 1 出納帳だけを 1 顧客として返す。
Google のクライアントを作らない・API を呼ばない。
"""

from src.config import RuntimeConfig
from src.logging.logger import setup_logger
from src.models import CustomerRow

logger = setup_logger()


class DirectMasterClient:
    """マスターの代わり。direct のとき `MasterSheetClient` の場所に入る。"""

    def __init__(self, runtime: RuntimeConfig, target_entry_type: str):
        self._runtime = runtime
        self._target_entry_type = target_entry_type

    def read_customer_rows(self) -> list[CustomerRow]:
        return [
            CustomerRow(
                row_number=0,
                customer_name=self._runtime.target_label or "direct",
                entry_type=self._target_entry_type,
                folder_url=(
                    f"https://drive.google.com/drive/folders/{self._runtime.target_folder_id}"
                ),
                sheet_url=(
                    f"https://docs.google.com/spreadsheets/d/{self._runtime.target_cashbook_id}"
                ),
            )
        ]

    def update_customer_status(self, row_number: int, status: str, last_processed: str) -> None:
        """マスターには書かない。status の文だけを 1 行ログに残す。"""
        logger.info(status, extra={"step": "direct_status"})
