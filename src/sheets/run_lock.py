"""同じ出納帳を 2 つの実行が同時に記帳しないための止め（仕様 4.3・4.5）。

出納帳の「実行状況」タブに 1 実行 = 1 行の名乗りを書く。あとから来た実行は、
自分より上に生きている名乗りがあれば、1 マスも書かずに `yielded` にして譲る。

時計は差し替えられる（`now` は JST の aware datetime、`monotonic` は 60 秒・
10 分の判定用）。テストは実際に待たない。
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING

from src.logging.logger import setup_logger

if TYPE_CHECKING:  # pragma: no cover - 型のためだけ
    from src.sheets.client import CashbookClient

logger = setup_logger()
JST = timezone(timedelta(hours=9))

# 実行状況タブの見出し（この順。仕様 4.3 の表）
RUN_LOCK_HEADERS = [
    "claimId",
    "execution",
    "requestId",
    "startedAt",
    "heartbeatAt",
    "state",
    "summary",
    "finishedAt",
]

RUN_LOCK_TTL_MINUTES = 20
RUN_LOCK_HEARTBEAT_SECONDS = 60
# 最後に書けた合図からこれだけ過ぎたら、止まった実行とみなして書き込みを止める
RUN_LOCK_LOST_MINUTES = 10

_A_CLAIM = 0
_B_EXECUTION = 1
_C_REQUEST = 2
_D_STARTED = 3
_E_HEARTBEAT = 4
_F_STATE = 5
_G_SUMMARY = 6
_H_FINISHED = 7

RUNNING = "running"
DONE = "done"
ERROR = "error"
YIELDED = "yielded"


class CashbookBusyError(RuntimeError):
    """ほかの実行が同じ出納帳を記帳中（メッセージに ID・顧客名を入れない）。"""

    def __init__(self) -> None:
        super().__init__("他の実行が記帳中")


class RunLockLostError(RuntimeError):
    """自分の名乗りが失われた（別の実行に取られた・止まりすぎた）。"""

    def __init__(self, message: str = "実行の名乗りが失われました") -> None:
        super().__init__(message)


class RunLockHeaderError(RuntimeError):
    """実行状況タブの A〜H の見出しが決まった並びと違う。"""

    def __init__(self, expected: list[str], actual: list[str]) -> None:
        self.expected = list(expected)
        self.actual = list(actual)
        super().__init__("実行状況タブの A〜H の見出しが決まった並びと違います")


def _now_jst() -> datetime:
    return datetime.now(JST)


def _cell(row: list, index: int) -> str:
    if index >= len(row) or row[index] is None:
        return ""
    return str(row[index]).strip()


def _parse_time(text: str) -> datetime | None:
    if not text:
        return None
    try:
        value = datetime.fromisoformat(text)
    except (TypeError, ValueError):
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=JST)
    return value


class RunLock:
    """1 顧客ぶんの名乗り。`acquire()` が通ってから `heartbeat()`/`finish()` を使う。"""

    def __init__(
        self,
        cashbook: CashbookClient,
        execution: str,
        request_id: str,
        *,
        now: Callable[[], datetime] = _now_jst,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        if not execution or not str(execution).strip():
            raise ValueError("execution を空にはできません")
        self._cb = cashbook
        self._execution = execution
        self._request_id = request_id
        self._now = now
        self._monotonic = monotonic
        self._claim_id = str(uuid.uuid4())
        self._row: int | None = None
        self._last_signal: float | None = None
        self._finished = False
        # 一度でも名乗りを失ったら、その実行ではもう戻らない（仕様 4.7 の 2）。
        self._lost = False

    @property
    def lost(self) -> bool:
        """名乗りを失ったか（`RunLockLostError` を上げたことがあるか）。"""
        return self._lost

    # ── 名乗り ─────────────────────────────────────
    def acquire(self) -> None:
        """名乗りを立てる。負けたら自分の行を `yielded` にして `CashbookBusyError`。"""
        self._claim_id = str(uuid.uuid4())
        rows = self._read()
        now = self._now()

        # 2. Cloud Run の再試行: 同じ execution の生きている行は自分の行として使う。
        # 引き継ぐのは、最後の合図（無ければ開始）が 10 分以内のときだけ（仕様 4.6 の 3）。
        for index, row in enumerate(rows[1:], start=2):
            if _cell(row, _B_EXECUTION) == self._execution and self._is_live(row, now):
                if not self._recent(row, now, RUN_LOCK_LOST_MINUTES):
                    # 古い行は running のまま残さず、閉じてからふつうの追記の道へ。
                    self._supersede(index, now)
                    break
                self._row = index
                existing = _cell(row, _A_CLAIM)
                if existing:
                    self._claim_id = existing
                # 前の試行が名乗りの確認より前に落ちていても、上に生きている
                # ほかの実行があれば譲る（C1 を崩さない）。
                self._check_above(rows, now)
                self._write_initial_heartbeat()
                return

        # 3. 自分の行を追記する（送り直さない）。`now` は追記の直前に取る（仕様 4.6 の 2）。
        now = self._now()
        signal = self._monotonic()
        values = [
            self._claim_id,
            self._execution,
            self._request_id,
            now.isoformat(),
            now.isoformat(),
            RUNNING,
            "",
            "",
        ]
        try:
            appended_row = self._cb.append_lock_row(values)
        except Exception:
            # あいまいな失敗: 読み直して自分の claimId を探す。無ければ例外。
            rows = self._read()
            index = self._find_own(rows)
            if index is None:
                raise
            self._row = index
            self._check_above(rows, now)
            # 行は書けていた（claimId がある）。取った瞬間の合図をここで確定する。
            self._last_signal = signal
            return

        if isinstance(appended_row, int) and not isinstance(appended_row, bool):
            self._row = appended_row if appended_row >= 2 else None

        # 4. 読み直す。自分より上に、ほかの実行の生きている名乗りがあれば負け。
        rows = self._read()
        index = self._find_own(rows)
        if index is not None:
            self._row = index
        elif self._row is None:
            self._lose("実行状況の自分の行を見つけられません")

        self._check_above(rows, now)

        # 5. 自分の行の行番号を覚えた（以後は A 列が自分の claimId の行だけ書く）。
        self._last_signal = signal

    def _check_above(self, rows: list[list], now: datetime) -> None:
        """自分より上に、ほかの実行の生きている名乗りがあれば負ける。"""
        if self._row is None:
            return
        for row in rows[1 : self._row - 1]:
            if _cell(row, _A_CLAIM) == self._claim_id:
                continue
            if _cell(row, _F_STATE) != RUNNING:
                continue
            if _cell(row, _B_EXECUTION) == self._execution:
                continue
            if self._is_live(row, now):
                self._mark_yielded(self._row)
                raise CashbookBusyError()

    def _check_above_live(self, rows: list[list], now: datetime) -> None:
        """合図のたびに上を見る（仕様 4.6 の 4）。あれば書かずに `RunLockLostError`。"""
        if self._row is None:
            return
        for row in rows[1 : self._row - 1]:
            if _cell(row, _A_CLAIM) == self._claim_id:
                continue
            if _cell(row, _F_STATE) != RUNNING:
                continue
            if _cell(row, _B_EXECUTION) == self._execution:
                continue
            if self._is_live(row, now):
                self._lose()

    # ── 合図 ──────────────────────────────────────
    def guard(self) -> None:
        """書き込みの入口で呼ぶ。合図（60 秒に 1 回まで）→ 名乗りの確かめ（仕様 4.7 の 1）。"""
        self.heartbeat()
        self.ensure_valid()

    def ensure_valid(self) -> None:
        """書いてよい名乗りか確かめる（API は呼ばない。仕様 4.6 の 1）。

        最後に書けた合図から 10 分を過ぎていたら `RunLockLostError`。名乗っていない
        （`acquire()` が通っていない）・終わっているときも同じく止める（fail-closed）。
        一度でも名乗りを失っていたら、書かずに止める（仕様 4.8 の 2）。
        """
        if self._lost:
            self._lose()
        if self._finished or self._last_signal is None:
            self._lose()
        if self._is_stale(self._monotonic()):
            self._lose()

    def heartbeat(self) -> None:
        """書き込みの直前に呼ぶ。(a) 60 秒たっていなければ何もしない。"""
        if self._lost:
            self._lose()
        if self._finished:
            return
        now_mono = self._monotonic()
        if (
            self._last_signal is not None
            and now_mono - self._last_signal < RUN_LOCK_HEARTBEAT_SECONDS
        ):
            return

        # (b) 書く前に自分の行を読み、A が自分の claimId・F が running でなければ止まる
        try:
            rows = self._read()
        except Exception as e:
            # 読みの失敗は書きの失敗と同じ扱い。型の名前だけ出し、10 分を過ぎていれば
            # 止め、そうでなければ書かず・時刻も新しくせずに戻る（仕様 4.8 の 1）。
            logger.error(
                f"実行状況を読めません: {type(e).__name__}",
                extra={"step": "run_lock_heartbeat_read_error"},
            )
            if self._is_stale(self._monotonic()):
                self._lose(cause=e)
            return
        now = self._now()
        # 読みの後に、前の合図から 10 分を過ぎていたら書かずに止まる（仕様 4.6 の 2）。
        if self._is_stale(self._monotonic()):
            self._lose()
        index = self._find_own(rows)
        if index is None:
            self._lose()
        self._row = index
        if _cell(rows[index - 1], _F_STATE) != RUNNING:
            self._lose()
        # 読んだ行で、自分より上にほかの実行の生きている名乗りがあれば書かずに止まる
        # （仕様 4.6 の 4）。
        self._check_above_live(rows, now)

        signal = self._monotonic()
        try:
            self._cb.update_lock_row(index, heartbeat_at=now.isoformat())
        except Exception as e:
            # (c) 合図の書き込みが失敗しても、型の名前だけ出して続ける。ただし
            # それまでの間に 10 分を過ぎていたら止まる（仕様 4.6 の 2）。
            logger.error(
                f"実行状況の合図を書けません: {type(e).__name__}",
                extra={"step": "run_lock_heartbeat_error"},
            )
            if self._is_stale(self._monotonic()):
                self._lose(cause=e)
            return
        if self._is_stale(self._monotonic()):
            # 遅れて届いた合図で、取られた名乗りを生き返らせない。書けた合図も
            # ここでは確定しない（仕様 4.6 の 2）。
            self._lose()
        self._last_signal = signal

    # ── 終わり ─────────────────────────────────────
    def finish(self, state: str, summary: str) -> None:
        """結果を書く。例外は外へ出さない（自分の行でなければ書かない）。

        名乗りを失った後に `done` を書こうとしたら、`error` / `RunLockLostError`
        に変える（仕様 4.7 の 2）。
        """
        if self._finished:
            return
        if state == DONE and self._lost:
            state = ERROR
            summary = "RunLockLostError"
        self._finished = True
        try:
            rows = self._read()
            index = self._find_own(rows)
            if index is None:
                return
            self._row = index
            now = self._now()
            self._cb.update_lock_row(
                index,
                heartbeat_at=now.isoformat(),
                state=state,
                summary=summary,
                finished_at=now.isoformat(),
            )
        except Exception as e:
            logger.error(
                f"実行状況の終わりを書けません: {type(e).__name__}",
                extra={"step": "run_lock_finish_error"},
            )

    # ── 中で使う ────────────────────────────────────
    def _lose(
        self,
        message: str | None = None,
        cause: BaseException | None = None,
    ) -> None:
        """名乗りを失ったことを覚えてから `RunLockLostError` を上げる（仕様 4.7 の 2）。"""
        self._lost = True
        error = RunLockLostError() if message is None else RunLockLostError(message)
        raise error from cause

    def _read(self) -> list[list]:
        rows = self._cb.read_lock_rows()
        return rows if isinstance(rows, list) else []

    def _find_own(self, rows: list[list]) -> int | None:
        for index, row in enumerate(rows[1:], start=2):
            if _cell(row, _A_CLAIM) == self._claim_id:
                return index
        return None

    def _is_live(self, row: list, now: datetime) -> bool:
        """`running` で、最後の合図（無ければ開始）から 20 分以内なら生きている。

        時刻が読めない `running` は生きていると数える（fail-closed。仕様 4.5 の 4）。
        """
        if _cell(row, _F_STATE) != RUNNING:
            return False
        last = self._last_time(row)
        if last is None:
            return True
        return now - last <= timedelta(minutes=RUN_LOCK_TTL_MINUTES)

    def _recent(self, row: list, now: datetime, minutes: int) -> bool:
        """最後の合図（無ければ開始）が `minutes` 分以内か（仕様 4.6 の 3）。

        時刻が読めない `running` は「古いとは言えない」ので引き継ぎを受ける
        （4.5 の 4 の fail-closed と同じ扱い）。
        """
        last = self._last_time(row)
        if last is None:
            return True
        return now - last <= timedelta(minutes=minutes)

    @staticmethod
    def _last_time(row: list) -> datetime | None:
        return _parse_time(_cell(row, _E_HEARTBEAT)) or _parse_time(_cell(row, _D_STARTED))

    def _is_stale(self, now_mono: float) -> bool:
        """最後に確定した合図から 10 分を過ぎているか。"""
        return (
            self._last_signal is not None
            and now_mono - self._last_signal > RUN_LOCK_LOST_MINUTES * 60
        )

    def _write_initial_heartbeat(self) -> None:
        """引き継いだ行に最初の合図を書く。書けなければ続けない（仕様 4.6 の 3）。"""
        if self._row is None:
            return
        now = self._now()
        signal = self._monotonic()
        try:
            self._cb.update_lock_row(self._row, heartbeat_at=now.isoformat())
        except Exception as e:
            logger.error(
                f"実行状況の合図を書けません: {type(e).__name__}",
                extra={"step": "run_lock_heartbeat_error"},
            )
            self._lose(cause=e)
        self._last_signal = signal

    def _supersede(self, row: int, now: datetime) -> None:
        """10 分を過ぎた同じ実行の行を、`error` / `superseded` にして閉じる。"""
        try:
            self._cb.update_lock_row(
                row,
                heartbeat_at=now.isoformat(),
                state=ERROR,
                summary="superseded",
                finished_at=now.isoformat(),
            )
        except Exception as e:
            logger.error(
                f"実行状況の古い名乗りを閉じられません: {type(e).__name__}",
                extra={"step": "run_lock_supersede_error"},
            )

    def _mark_yielded(self, row: int) -> None:
        try:
            now = self._now()
            self._cb.update_lock_row(
                row,
                heartbeat_at=now.isoformat(),
                state=YIELDED,
                summary="",
                finished_at=now.isoformat(),
            )
        except Exception as e:
            logger.error(
                f"実行状況に譲ったことを書けません: {type(e).__name__}",
                extra={"step": "run_lock_yield_error"},
            )
