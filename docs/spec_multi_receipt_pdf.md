# レシート OCR: 1 本の PDF に何枚も入ったレシートを、途中で切らずに全部読む 仕様 1.0

- 2026-12-19 起こした。1.0 を利用者が了解（12-19「その流れで進めて」。12-19 の 263 行は利用者が手で直している＝消さない。手で書き終えたファイルの【済】は利用者が自分で付ける）。発端: 本物の顧客 1 人（ID・名前・ファイル名・金額はリポジトリに書かない）の現金レシートの記帳（`receipt-ocr-job-7vs54`、画面から起動＝`TARGET_SCOPE=direct`）。PDF の多くは、1 ページにレシートを 3〜4 枚並べてスキャンし、それが最大 9 ページほど続く形（1 本に 20〜30 枚）。利用者「ぜんぜん正確に記帳できていない」。
- リスク: 高（記帳の金額・日付を決める読み取り＝お金）。ただし書き込み・状態・照らしの決まりは変えない。監査は Opus 5.5 xhigh。
- 実装は worktree の go-job（OpenCode + Go）。Claude はコード・テストを書かない（`.env.example` と `README.md` の表は Claude が直してよい）。

## 1. 目的

複数のレシートが入った PDF でも、

1. AI の答えが出力の上限で途中で切れないようにする。切れたときは「切れた」と分かるようにする。
2. Vision の文字読みを 5 ページ目で止めず、全ページ（上限 30 ページ）読む。
3. Gemini が PDF を読むときの細かさ（`media_resolution`）を設定で選べるようにする。既定は今のまま。どれにするかは §8 の試しで決める。
4. Vision が PDF を読めなかったときの理由をログに残す（今は黙って 0 ページになる）。

## 2. 今の穴（実行の記録とコードで確かめた事実）

### 2.1 実行の記録（`receipt-ocr-job-7vs54`、2026-12-19 13:36〜13:43、出納帳の「実行状況」とログ）

- 70 ファイル → 263 行: 成功 117・要手入力 146。出納帳にはこの実行の行しか無い（5〜267 行目）。
- 要手入力 146 行の理由（AI 詳細ログの文）:
  - 「画像からの読みが無い」76 行（10 ファイル）。画像からの読みが `parse_error` で 0 明細になり、文字からの明細を全部要確認にした。金額は空。
  - 「文字からの読みが無い」16 行。文字からの読みが `parse_error` か、Vision が文字を返さなかった。
  - 読み手どうしの食い違い（金額・日付・桁）約 50 行。
  - 両方の読みが `parse_error` の 4 ファイルは「※AI抽出要確認」1 行だけ＝中の 20 枚以上のレシートは 1 枚も記帳されていない。
- ログの「JSONパース失敗」26 件（画像から 14・文字から 12）。画像からの失敗は全部 3,900〜4,250 字目で切れている（`Unterminated string`・`Expecting ',' delimiter` など）＝答えを書いている途中で止まった。文字からの失敗には 339〜694 字目で切れたものもある（考える分で上限をほぼ使い切った）。
- ログの「PDF OCR: …（N pages）」: 5 ページが 9 本（実物は 8・9 ページのものがある＝6 ページ目から先の文字が無い）。0 ページが 5 本（どれも 1 ページ・レシート 1 枚の PDF。理由はログに無い）。

### 2.2 コードの事実

- `src/config.py`: `AiConfig.max_tokens = 2048`。`load_config` の `AI_MAX_TOKENS` の既定は `"2048"`（`int()` だけで範囲を見ない）。もう 1 人の読み手（`src/main.py` の `replace(config.ai, model=…, thinking_level=…)`）も同じ 2048 を受け継ぐ。
- `src/ai/gemini.py` `_generate_config()` は `max_output_tokens=self._config.max_tokens` を送る。公式（ai.google.dev の型の頁、2026-12-19 に確認）: `gemini-3.5-flash-lite`・`gemini-3.8-flash` とも出力の上限は 65,536 トークン、出力の料金は考える分を含む＝`max_output_tokens` は考える分と答えの合計に掛かる。料金は実際に出した分だけ。
- 1 枚のレシートの答え（v3 の欄）は約 350 字。2048 では 11〜12 枚で切れる。
- 切れた答えは `src/ai/parsing.py` `parse_receipt_items` で `json.JSONDecodeError` → 種類 `parse_error`・0 明細。`GeminiExtractor.last_call_info["finish_reason"]` には `MAX_TOKENS` が入るが、誰も見ていない。
- `src/ocr/vision.py` `_from_pdf()` は `pages=list(range(1, max_pdf_pages + 1))` の 1 回だけ。`OcrConfig.max_pdf_pages = 5`（`OCR_MAX_PDF_PAGES`）。公式（cloud.google.com/vision/docs/file-small-batch、2026-12-19）: 同期の `files:annotate` は 1 回 5 ページまで。応答 `AnnotateFileResponse` は `total_pages`・`error` を持つ（手元の `google-cloud-vision` の型で確認）。今のコードは `fr.error` を見ず、ページの `pr.error` は黙って飛ばす。
- PDF の細かさ: 公式（ai.google.dev の media-resolution の頁、2026-12-19）: Gemini 3 の既定は PDF 1 ページ 560 トークン（画像は 1,120）。`high` で PDF も 1,120。手元の `google-genai` 1.73.1 は `types.GenerateContentConfig.media_resolution`（`types.MediaResolution.MEDIA_RESOLUTION_LOW` / `_MEDIUM` / `_HIGH`）を持つ。1 回の要求に入るファイルは 1 つなので、要求全体の設定で足りる（部品ごとの設定は使わない）。
- 比較モード（`RUN_MODE=compare`）は `GeminiExtractor` と OCR を共用する。出力の上限は `src/compare/runner.py` の `_model_ai_config`・`_reader_ai_config` が `replace(self._config.ai, max_tokens=…)` で自分の値（`src/compare/config.py`、既定 2048）に置き換える。`media_resolution` のような新しい欄は `replace` でそのまま受け継がれる。

## 3. 作業範囲

- 変える: `src/config.py`・`src/ai/gemini.py`・`src/ai/base.py`（注記だけ）・`src/ocr/vision.py`・`src/main.py`（AI 設定の 1 行だけ）・テスト（§7）。
- Claude が直す: `.env.example`・`README.md`（設定の表と §「AI の設定」の箇条）。
- 変えない: `src/processing/`（manager・reading・reconcile・duplicates・planning）・`src/sheets/`・`src/drive/`・`src/rules/`・`src/compare/`・`src/ai/prompts.py`（指示文）・`src/ai/parsing.py`・`src/ai/factory.py`・`src/ocr/fallback.py`・`src/ocr/factory.py`・`.github/`・`Dockerfile`・`requirements*.txt`・`pyproject.toml`・`クレカ明細自動仕訳/`。
- しないこと（§9 に記録）: PDF をページごとに分けて読むこと・Vision が文字を返さない PDF でももう 1 人を呼ぶこと・指示文の変更・PDF の細かさの既定の切り替え（§8 の後に別のコミット）。

## 4. 安全の条件（変えない。すべてテストで確かめる）

- N1 出納帳・処理管理・AI 詳細ログ・【済】・重複・照らし（`reconcile`）・M 列の決まりは変えない（§3 の「変えない」ファイルに触れない）。
- N2 比較モードの動きを変えない: 出力の上限は今どおり `src/compare/config.py` の値、Vision は `OCR_MAX_PDF_PAGES` が無いとき 5 ページまで、`media_resolution` は送らない（`AI_PDF_MEDIA_RESOLUTION` を読まない）。
- N3 途切れた答えから明細を作らない（今どおり 0 明細）。変えるのは失敗の種類の名前（`parse_error` → `truncated`）とログだけ。
- N4 `AI_PDF_MEDIA_RESOLUTION` が無い・空・`none` のとき、Gemini への要求は今と同じ（`GenerateContentConfig` に `media_resolution` を入れない）。画像（JPEG・PNG・WEBP）と文字からの読みには、設定があっても入れない。
- N5 Vision: 1 回の要求は 5 ページ以下。`total_pages` を超えるページを 2 回目以降に頼まない。`OCR_MAX_PDF_PAGES` を超えない。ページの文字はページの順につなぐ。1 回目の要求の形（`pages=[1..min(5, 上限)]`）は今と同じ。
- N6 2 回目以降の Vision の要求が失敗しても、それまでのページの文字は捨てない（OCR 全体を失敗にしない）。1 回目の失敗は今どおり（`extract_text` の `except` → `OcrResult(error=…)`）。
- N7 ログに鍵・レシートの中身（OCR の文字・金額）を出さない。出してよいのはファイル名・数・Vision の誤りの文（200 字まで）。
- N8 設定の誤り（範囲外の数・知らない値）は `load_config` で `ValueError`（今の設定の誤りと同じく、起動で終了コード 1）。

## 5. 実装

### 5.1 出力の上限（`src/config.py`）

1. 定数を足す（`DEFAULT_SECOND_READER_MODEL` の近く）:

   ```python
   # 主ともう 1 人の読み手の出力の上限（考える分を含む）。型の上限は 65,536（2026-12-19 公式）。
   DEFAULT_AI_MAX_TOKENS = 32768
   AI_MAX_TOKENS_LIMIT = 65536
   ```

2. `AiConfig.max_tokens: int = DEFAULT_AI_MAX_TOKENS`。
3. 新しい関数（`_parse_ai_request_timeout` の近く）:

   ```python
   def _parse_ai_max_tokens(raw: str | None) -> int:
       """AI_MAX_TOKENS。無い・空は 32768。1〜65536 の整数だけ。"""
   ```

   - `raw` が None か `raw.strip() == ""` → `DEFAULT_AI_MAX_TOKENS`。
   - `int(raw.strip())` が `ValueError` → `ValueError(f"AI_MAX_TOKENS は 1〜{AI_MAX_TOKENS_LIMIT} の整数でなければなりません (received={raw!r})")`。
   - 1 未満か `AI_MAX_TOKENS_LIMIT` 超 → 同じ文の `ValueError`。
4. `load_config` の `AiConfig(...)` で `max_tokens=_parse_ai_max_tokens(os.environ.get("AI_MAX_TOKENS"))`。
5. もう 1 人は今どおり `replace(config.ai, …)` で同じ値を受け継ぐ（`main.py` の組み立ては変えない）。

32768 にする理由: 1 枚約 350 字（約 150〜200 トークン）なので、考える分を足しても 100 枚を超える PDF まで切れない。型の上限より小さい。料金は実際に出した分だけなので、普段のレシートの費用は変わらない。

### 5.2 途切れの見分け（`src/ai/gemini.py`・`src/ai/base.py`）

1. `GeminiExtractor` に新しいメソッド:

   ```python
   def _mark_truncated(self, file_name: str) -> None:
       """parse_error で、応答が出力の上限で止まっていたら種類を truncated にする。"""
   ```

   - `self.last_extraction_error != "parse_error"` なら何もしない。
   - `info = self.last_call_info`。`info` が dict で `info.get("finish_reason") == "MAX_TOKENS"` のときだけ:
     - `self.last_extraction_error = "truncated"`
     - `logger.warning(f"出力の上限で途切れました: {file_name} 上限={self._config.max_tokens} 出力={info.get('output_tokens')} 考え={info.get('thinking_tokens')}", extra={"step": "ai_truncated"})`
2. `extract_receipt_data`: `items = self._parse_response(...)` の直後、`if not items:` の中で `self._mark_truncated(file_name)` を呼ぶ（その後の `AI抽出: … (error=…)` のログに新しい種類が出る）。
3. `extract_from_file`: `items = self._parse_response(...)` の直後、`if not items:` のとき `self._mark_truncated(file.file_name)` を呼ぶ。
4. JSON が読めたとき（`finish_reason` が `MAX_TOKENS` でも）は何も変えない（明細はそのまま・種類 None）。
5. `src/ai/base.py` の種類の注記に 1 行足す: `# - "truncated": 出力の上限（max_output_tokens）で答えが途中で切れた`。
6. 呼ぶ側の影響: `src/processing/` は種類を文として書くだけ（`AI抽出失敗（両読み）: 画像=truncated, …`・`読めなかった（truncated）`）。`parse_error` と等しいかを見ている所は無い（`text_first` の札は `ocr_empty` だけを見る）＝変えなくてよい。

### 5.3 PDF の細かさ（`src/config.py`・`src/ai/gemini.py`）

1. `src/config.py`:

   ```python
   PDF_MEDIA_RESOLUTIONS = ("low", "medium", "high")
   ```

   - `AiConfig.pdf_media_resolution: str | None = None`（None＝送らない＝今の既定）。
   - 新しい関数:

     ```python
     def _parse_ai_pdf_media_resolution(raw: str | None) -> str | None:
         """AI_PDF_MEDIA_RESOLUTION。無い・空・none は None。low / medium / high（大文字小文字を問わない）。"""
     ```

     それ以外 → `ValueError(f"AI_PDF_MEDIA_RESOLUTION は low / medium / high / none のいずれか (received={raw!r})")`。
   - `load_config`: `pdf_media_resolution=None if runtime.is_compare else _parse_ai_pdf_media_resolution(os.environ.get("AI_PDF_MEDIA_RESOLUTION"))`（比較では読まない・検査しない。`AI_SECOND_READER` と同じ扱い）。
2. `src/ai/gemini.py`:
   - モジュールの表:

     ```python
     _MEDIA_RESOLUTION = {
         "low": types.MediaResolution.MEDIA_RESOLUTION_LOW,
         "medium": types.MediaResolution.MEDIA_RESOLUTION_MEDIUM,
         "high": types.MediaResolution.MEDIA_RESOLUTION_HIGH,
     }
     ```

   - `_generate_config(self, *, media_resolution: str | None = None)`。`media_resolution` が None でなければ `kwargs["media_resolution"] = _MEDIA_RESOLUTION[media_resolution]`。None なら kwargs に入れない（N4）。
   - `extract_from_file`: `media = getattr(self._config, "pdf_media_resolution", None) if file.mime_type == "application/pdf" else None` を作り、`config=self._generate_config(media_resolution=media)` を渡す。
   - `extract_receipt_data`（文字から）は `self._generate_config()` のまま。
   - もう 1 人も `replace(config.ai, …)` で同じ値を受け継ぐ（主ともう 1 人の両方に効く）。

### 5.4 Vision で全ページ（`src/config.py`・`src/ocr/vision.py`）

1. `src/config.py`:
   - `OcrConfig.max_pdf_pages: int = 30`。
   - 新しい関数:

     ```python
     def _parse_ocr_max_pdf_pages(raw: str | None, *, is_compare: bool) -> int:
         """OCR_MAX_PDF_PAGES。無い・空は 30（比較では今までの 5）。1〜200 の整数だけ。"""
     ```

     範囲の外・整数でない → `ValueError(f"OCR_MAX_PDF_PAGES は 1〜200 の整数でなければなりません (received={raw!r})")`。
   - `load_config` の `OcrConfig(...)` で `max_pdf_pages=_parse_ocr_max_pdf_pages(os.environ.get("OCR_MAX_PDF_PAGES"), is_compare=runtime.is_compare)`。
2. `src/ocr/vision.py`:
   - 定数 `VISION_PAGES_PER_REQUEST = 5`（公式の上限）、`_ERROR_TEXT_LIMIT = 200`。
   - 新しいメソッド（1 回の要求）:

     ```python
     def _annotate_pdf_pages(
         self, file: DriveFile, pages: list[int]
     ) -> tuple[list[str], float, int, int, list[str]]:
         """pages（5 以下）を 1 回で読む。
         戻り: (ページの文字の並び, 信頼度の合計, 信頼度を数えたページ数, total_pages, 誤りの文の並び)
         例外はそのまま上げる。"""
     ```

     - 今の `_from_pdf` と同じ `InputConfig`・`Feature(DOCUMENT_TEXT_DETECTION)`・`AnnotateFileRequest(pages=pages)` を作り、`self._client.batch_annotate_files(requests=[req])` を 1 回呼ぶ。
     - `for fr in resp.responses:`
       - `total = max(total, int(getattr(fr, "total_pages", 0) or 0))`
       - `fr.error.message` があれば誤りの並びに足す。
       - `for pr in fr.responses:` `pr.error.message` があれば、そのページ番号（`pr.context.page_number`、無ければ 0）が `total` 以下か、`total` が 0 か、ページ番号が 0 のときだけ誤りに足す（無いページへの誤りは数えない）。どちらでも `continue`。
       - 誤りの無いページは今と同じ（`full_text_annotation.text` を足し、`ft.pages` の `confidence` を足して数える）。
   - `_from_pdf(file)` を次の順に書き直す:
     1. `cap = max(1, self._config.max_pdf_pages)`。`first = list(range(1, min(VISION_PAGES_PER_REQUEST, cap) + 1))`。
     2. `texts, conf_sum, conf_pages, total, errors = self._annotate_pdf_pages(file, first)`（例外はそのまま＝今の `extract_text` の `except` で OCR 失敗。N6）。
     3. `last = min(total, cap)`、`next_page = first[-1] + 1`。`while next_page <= last:`
        - `pages = list(range(next_page, min(next_page + VISION_PAGES_PER_REQUEST - 1, last) + 1))`
        - `try:` `_annotate_pdf_pages(file, pages)` を呼び、文字・信頼度・ページ数・誤りを後ろに足す。
        - `except Exception as e:` `logger.error(f"PDF OCR の続きが読めません: {file.file_name} {pages[0]}〜{pages[-1]} ページ: {type(e).__name__}", extra={"step": "ocr_pdf_chunk_error", "file_id": file.file_id})` → `break`（それまでの文字は残す）。
        - `next_page = pages[-1] + 1`
     4. `total > cap` なら `logger.warning(f"PDF OCR: {file.file_name} は {total} ページ。{cap} ページまで読みました", extra={"step": "ocr_pdf_page_cap", "file_id": file.file_id})`。
     5. `errors` があれば `logger.warning(f"PDF OCR の誤り: {file.file_name} {len(errors)} 件: {errors[0][:_ERROR_TEXT_LIMIT]}", extra={"step": "ocr_pdf_error", "file_id": file.file_id})`。
     6. `combined = "\n".join(texts)`、`avg = conf_sum / conf_pages if conf_pages else 0.0`。
     7. `logger.info(f"PDF OCR: {file.file_name} ({conf_pages} pages / 全 {total} ページ)", extra={"step": "ocr", "file_id": file.file_id})`。
     8. `return OcrResult(raw_text=combined, engine="vision", confidence=avg, page_count=max(conf_pages, 1))`（形は今と同じ）。
   - `total_pages` が 0（分からない）なら 2 回目は頼まない＝今と同じ 1 回。
   - `VisionDocumentOcrEngine` は `_from_pdf` を受け継ぐ（変えない）。
   - Vision の料金は 1 ページ 0.0015 ドル（11-21 に公式で確認済み）。9 ページの PDF で 1 本 0.0135 ドル。

### 5.5 起動の 1 行（`src/main.py`）

`ai_config` の 1 行の後ろに足す（比較では今どおり出さない）:

```
… 並行={config.read_workers} まとめ={config.write_group_files} 出力上限={config.ai.max_tokens} PDF解像度={config.ai.pdf_media_resolution or '既定'} OCRページ={config.ocr.max_pdf_pages}
```

### 5.6 文書（Claude）

- `.env.example`: `AI_MAX_TOKENS`（既定 32768・1〜65536）・`AI_PDF_MEDIA_RESOLUTION`（`low` / `medium` / `high` / `none`、既定は送らない）・`OCR_MAX_PDF_PAGES`（既定 30、比較では 5）を注記つきで。
- `README.md`: 設定の表に 3 行・「AI の設定」の箇条に 1 行。

## 6. 入れる順（1 歩）

小さいので分けない。go-job 1 回 → Claude が差分を全部読む・テスト → Opus 5.5 xhigh 監査 → 直し → 利用者の了解で main・push（＝本番ジョブが作り直される。既定で変わるのは出力の上限と Vision のページだけ）→ §8。

## 7. テスト（pytest。ネットワークを使わない。値はすべて架空）

### 7.1 設定（`tests/test_config.py` に足す）

- C1 既定: `AI_MAX_TOKENS`・`AI_PDF_MEDIA_RESOLUTION`・`OCR_MAX_PDF_PAGES` が無い → `ai.max_tokens == 32768`・`ai.pdf_media_resolution is None`・`ocr.max_pdf_pages == 30`。
- C2 `AI_MAX_TOKENS`: `"4096"`→4096、`" 65536 "`→65536、`"1"`→1。`"0"`・`"65537"`・`"abc"`・`"1.5"` → `ValueError`（文に `AI_MAX_TOKENS`）。
- C3 `AI_PDF_MEDIA_RESOLUTION`: `"HIGH"`→`"high"`、`"medium"`、`"low"`、`"none"`・`""`→None。`"ultra_high"`・`"x"` → `ValueError`。
- C4 `OCR_MAX_PDF_PAGES`: `"12"`→12、`"200"`→200。`"0"`・`"201"`・`"x"` → `ValueError`。
- C5 比較（`RUN_MODE=compare` と比較に要る変数）で `AI_PDF_MEDIA_RESOLUTION=high`・`OCR_MAX_PDF_PAGES` なし → `ai.pdf_media_resolution is None`・`ocr.max_pdf_pages == 5`。`AI_PDF_MEDIA_RESOLUTION=x` でも比較では例外にならない。
- C6 もう 1 人: `replace(config.ai, model="gemini-3.8-flash", thinking_level="low")` が `max_tokens`・`pdf_media_resolution` を受け継ぐ（`AI_PDF_MEDIA_RESOLUTION=high` のとき）。
- 変えてよい今のテスト（期待の値だけ）: `tests/test_config.py` の `test_other_defaults_unchanged` の `2048`→`32768`、`tests/test_compare_gemini.py` の `TestDefaults` の `max_output_tokens == 2048`→`32768`（`AiConfig()` を直に作るため。比較の実行の値は `src/compare/config.py` で今どおり 2048＝`tests/test_compare_config.py` は変えない）、`tests/test_manager_second_reader.py` の `ai_config` の文の期待（§5.5 の後ろの 3 つを足すだけ）。これ以外の今のテストは変えない。

### 7.2 途切れ（新しい `tests/test_gemini_truncation.py`）

偽の `genai.Client`（`patch("src.ai.gemini.genai.Client")`）。応答は `text`・`candidates[0].finish_reason`（`.name` を持つもの）・`usage_metadata` を持つ偽物。

- T1 `extract_from_file`（PDF）: 応答 `'[{"date": "2026-01-0'`・`MAX_TOKENS`・出力 2040 → `[]`・`last_extraction_error == "truncated"`・`ai_truncated` の警告が 1 回（文にファイル名・`上限=`）。
- T2 `extract_receipt_data`: 同じ応答 → `[]`・`"truncated"`。
- T3 壊れた JSON・`STOP` → `"parse_error"`（今どおり）・`ai_truncated` の警告なし。
- T4 正しい JSON・`MAX_TOKENS` → 明細が返る・種類 None・警告なし。
- T5 API の例外 → `"api_error"`（今どおり）。
- T6 `finish_reason` が無い（`candidates` が空）・壊れた JSON → `"parse_error"`。

### 7.3 PDF の細かさ（新しい `tests/test_gemini_media_resolution.py`）

- R1 PDF・`pdf_media_resolution="high"` → `generate_content` の `config.media_resolution == types.MediaResolution.MEDIA_RESOLUTION_HIGH`。`"low"`・`"medium"` も同じく。
- R2 PDF・None → `config.media_resolution is None`。ほかの欄（`max_output_tokens`・`temperature`・`thinking_config`・`system_instruction`）は R1 と同じ。
- R3 `image/jpeg`・`image/png`・`image/webp` で `"high"` → `config.media_resolution is None`。
- R4 `extract_receipt_data` で `"high"` → `config.media_resolution is None`。
- R5 `contents` の形（`Part.from_bytes(data=…, mime_type=…)` と依頼文）は R1・R2 で同じ（部品に `media_resolution` を付けない）。

### 7.4 Vision（新しい `tests/test_vision_pdf_pages.py`）

`patch("src.ocr.vision.vision.ImageAnnotatorClient")` で偽の `batch_annotate_files`。頼まれた `pages` に応じて、ページごとに `context.page_number`・`error.message`・`full_text_annotation.text`・`full_text_annotation.pages[].confidence` を持つ偽の応答を返す。`fr.total_pages`・`fr.error.message` も持たせる。

- V1 全 12 ページ・上限 30 → 呼ぶのは 3 回、`pages` は `[1,2,3,4,5]`・`[6,7,8,9,10]`・`[11,12]`。`raw_text` は 12 ページの文字をページの順に `"\n"` でつないだもの。`page_count == 12`。信頼度は 12 ページの平均。
- V2 全 3 ページ → 1 回だけ・`pages == [1,2,3,4,5]`（今と同じ要求）。4・5 ページの誤りの応答が来ても `ocr_pdf_error` は出さない。
- V3 上限 7・全 12 ページ → `[1..5]`・`[6,7]` の 2 回。`ocr_pdf_page_cap` の警告（文に 12 と 7）。
- V4 ファイルの誤り（`fr.error.message="bad pdf"`・ページの応答なし・`total_pages` 0）→ `raw_text == ""`・`error` は None（今どおり）・`ocr_pdf_error` の警告（文に `bad pdf`）。
- V5 全 3 ページで 2 ページ目だけ誤り → 1・3 ページの文字をつなぐ・`ocr_pdf_error` の件数 1。
- V6 全 12 ページで 2 回目が例外 → 例外を外へ出さない・`raw_text` は 1〜5 ページの文字・呼ぶのは 2 回だけ・`ocr_pdf_chunk_error` の誤りのログ。
- V7 1 回目が例外 → `extract_text` の戻りは `error` あり・`raw_text == ""`（今どおり）。
- V8 `total_pages` が 0（誤りなし・文字あり）→ 1 回だけ。
- V9 上限 3 → 1 回目の `pages == [1,2,3]`。
- V10 `VisionDocumentOcrEngine` でも V1 と同じ `pages` の並び・`engine == "vision_document"`。
- V11 誤りの文が 500 字 → ログの文には 200 字まで。
- V12 ログに OCR の文字（偽のページの文字）が出ない。

### 7.5 起動の 1 行

- `tests/test_manager_second_reader.py` の `ai_config` の文の期待に `出力上限=32768 PDF解像度=既定 OCRページ=30` を足す。`AI_PDF_MEDIA_RESOLUTION=high` のとき `PDF解像度=high` になる 1 本を足す。

### 7.6 変異（テストが赤になることを確かめて報告。直したら必ず戻す）

- X1 `DEFAULT_AI_MAX_TOKENS` を 2048 に戻す → C1 赤。
- X2 `_mark_truncated` を呼ばない → T1・T2 赤。
- X3 `MAX_TOKENS` を見ずに `parse_error` を全部 `truncated` にする → T3 赤。
- X4 画像にも `media_resolution` を付ける → R3 赤。
- X5 比較でも `AI_PDF_MEDIA_RESOLUTION` を読む → C5 赤。
- X6 1 回のページ数を 6 にする → V1 赤。
- X7 上限を見ない（`last = total`）→ V3 赤。
- X8 2 回目の例外を外へ出す → V6 赤。
- X9 無いページの誤りも数える → V2 赤。
- X10 比較で Vision の既定を 30 にする → C5 赤。

### 7.7 通すもの

`pytest -q`（始める前と同じ数＋新しいテストが全部緑。xfail は今の 1 つのまま）・`ruff check src/ tests/`・`ruff format --check src/ tests/`。

## 8. 入れた後の確かめ（Claude と利用者）

1. CI・Deploy to Cloud Run の成功、ジョブのイメージが新しいコミットであること。
2. 見るだけの試し（`RUN_MODE=validate`＝何も書かない・【済】も付けない・実行状況も名乗らない）を、発端の顧客で 2 回（Cloud Console「オーバーライドを使用して実行」。利用者の了解で）:
   - 共通: `TARGET_SCOPE=direct`・`TARGET_FOLDER_ID`・`TARGET_CASHBOOK_ID`・`RUN_REQUEST_ID`（新しい UUID）・`TARGET_LABEL`・`EXCLUDED_FILE_NAME_PREFIXES=【重複】`（12-19 に【済】が付いたファイルも読む）。
   - (a) `AI_PDF_MEDIA_RESOLUTION` なし（今の細かさ） (b) `AI_PDF_MEDIA_RESOLUTION=high`。
   - 見るもの: `ai_truncated`・`JSONパース失敗` が 0／`PDF OCR` が全ページ（8・9 ページのものも）／`ocr_pdf_error` の文（0 ページだった 5 本の理由）／`VALIDATE:` の行の success予定・manual予定の合計を 12-19 の 117・146 と比べる／もう 1 人のまとめ。
3. Claude が、食い違いが残ったレシートを画像で確かめる（抜き取り。答えの案は利用者が確かめる）。
4. 利用者が PDF の細かさの既定を決める → 決めた値で `load_config` の既定を変える小さなコミット（監査は差分だけ）。
5. 発端の顧客の 12-19 の記帳（263 行）は、利用者がもう画像を見て手で直している＝**消して記帳し直さない**（利用者の手の作業を消すため）。
6. 二重の行の恐れ（今のコードの動き。この仕様では変えない）: 12-19 の 70 本のうち、要手入力の行を持つ 46 本には【済】が付いていない。そのうち 42 本は番号 0 以上の印だけなので、次にその顧客の記帳を押すと読み直され、処理管理に無い番号の明細が「※再読取要確認」の行として足される（`manager.py` の `pending`・`has_marks`）。この仕様で読める枚数が増えると、足される行も増える＝利用者が手で書いたレシートと重なる。残りの 4 本は `:-1` の印なので読み直されない。防ぎ方（利用者が決める）: 手で書き終えたファイルの名前の頭に【済】を付ける、など。

## 9. 記録だけ（この仕様では直さない）

- PDF をページごとに分けて読むこと（新しい依存 `pypdf` などが要る＝利用者の了解が要る）。§8 の試しで、枚数の取りこぼし・ページをまたぐ取り違えが残るときに別の仕様で。
- Vision が文字を返さない PDF（12-19 に 5 本）でももう 1 人を呼ぶこと（11-22 の決まり「OCR の文字が無いファイルは呼ばない」を変える）。§8 で理由が分かってから利用者に聞く。
- 読み手どうしの食い違い（年を 1 年前と読む・3 と 5・「¥」を 7 と読む）は今の照らしで要確認になる＝この仕様では直さない。§8 の試しの後に数を見て決める。
- `gemini-3.8-flash` の出力の料金は 2027-01-01 から 3.75 → 7.50 ドル／100 万トークン（公式の型の頁、2026-12-19）。もう 1 人の費用の見直しは別に。

## 10. 実装と監査の記録（2026-12-19）

- 実装: worktree `receipt-20261219-multi-receipt-pdf`・ブランチ `go/multi-receipt-pdf`（main `b0461c8` から）。go-job 1 回（約 9 分）。変えたのは §3 の 5 ファイルと、テスト（新しい 3 本と §7.1 の 3 本）だけ。§7 の C1〜C6・T1〜T6・R1〜R5・V1〜V12・§7.5 のテスト 51 本。変異 X1〜X10 はどれも赤になり、戻した。
- Claude の確かめ: 差分を全部読んだ。実物の `google-cloud-vision` の型で `_from_pdf` を動かした（全 7 ページ → `[1..5]`・`[6,7]` の 2 回、誤りのページは飛ばしてログ、ファイルの誤りもログ）。sbx で 1624 passed・1 xfailed（始める前 1573 passed・1 xfailed）、`ruff check`・`ruff format --check` は緑。
- §5.6 の文書（`.env.example`・`README.md`）は Claude が書いた。
- Opus 5.5 xhigh 監査: **C0・H0・M0・L2**。監査役も実物の Vision・genai の型で、区切り（全 3・9・12・31 ページと上限 5・7・30 の組み合わせ）・ページの順・途切れの見分け（```json の囲みつきも）を確かめた。`FinishReason.MAX_TOKENS.name == "MAX_TOKENS"`、`media_resolution` は Developer API の `generationConfig.mediaResolution` に送られる。
  - L1 考える分だけで上限に達し、答えの文が無い（`resp.text` が None）ときは、今までどおり `api_error` で `truncated` にならない（前からある。明細 0 は守られる＝N3 は満たす。32768 ではまず起きない）。README の文を「答えの文が途中で切れて JSON にならないとき」に直した。コードの直しは記録だけ（直すときは、比較の `失敗:empty_response` の分け方を変えないこと＝N2）。
  - L2 比較で残る小さな違い（受け入れる）: (a) `AI_MAX_TOKENS` の範囲の検査（1〜65536）が比較でも効く＝65536 を超える値で比較が起動で止まる（その値は Gemini も断る）。空の値は、前は起動で止まり、今は通る。(b) 出力の上限で切れた答えは、比較の結果に `失敗:truncated` と出る（前は `失敗:parse_error`）。続きからの読み直し（`失敗:api_error`・`失敗:file_error` だけ）と score（`失敗:` の頭で数える）は変わらない。
- §8 の試しで見ること（監査の注）: `total_pages` がいつも入るか（0 なら 5 ページまで＝`PDF OCR` の行が `全 0 ページ`）／PDF の外のページが `page_number` 付きの誤りで返るか／1 回の応答のページがいつも頼んだ順か（コードは返った順につなぐ）。2 回目以降が失敗したときの OCR の結果に「一部だけ」の印は無い（両読みでは、文字の裏付けが無い明細は要確認になる＝安全側。`text_first` では 6 ページ目から先が読まれないのは前と同じ）。Vision の既定の送り直しは `DeadlineExceeded`・`ServiceUnavailable` だけ（429 は送り直さない）。

## 11. §8 の確かめの記録（2026-12-19〜20）

- §8 の 1: CI・Deploy 成功、ジョブのイメージは `receipt-ocr-job:41b4613`（ジョブの YAML で確認）。
- §8 の 2: 発端の顧客で validate を 2 回（Cloud Console「オーバーライドを使用して実行」。押す前に入力欄を読み戻し、実行の YAML でも確認）。共通: `RUN_MODE=validate`・`TARGET_SCOPE=direct`・`TARGET_FOLDER_ID`／`TARGET_CASHBOOK_ID`／`TARGET_LABEL`（12-19 の実行と同じ値）・新しい `RUN_REQUEST_ID`・`EXCLUDED_FILE_NAME_PREFIXES=【重複】`。
  - 処理管理は、出納帳に無いタブ名を `PROCESS_LOG_SHEET_NAME` で指した。validate はタブが無いと処理管理を空として読み（`_read_process_log_strict`・`ensure_log_sheets_exist(write=False)`）、`:-1` の飛ばしも重複の照らしも効かない＝試し用のタブを作らずに、70 本全部を 12-19 と同じ条件で読めた。出納帳には何も書いていない。
  - (a) 細かさなし（`receipt-ocr-job-4s24z`、約 10 分）: 70 本 → **明細 445**（success予定 374・manual予定 71・重複 0・error 0）。`ai_truncated` 0・`JSONパース失敗` 0。
  - (b) `AI_PDF_MEDIA_RESOLUTION=high`（`receipt-ocr-job-p5dk5`、約 10 分）: 70 本 → **明細 448**（success予定 368・manual予定 80）。`ai_truncated` 0。`JSONパース失敗` 5（途切れではなく壊れた JSON。4 件は文字からの読み＝細かさを使わない側で、2 分の間に固まって起きた。1 件は画像からの読みで、もう 1 人も同じファイルで `parse_error`）。
  - 12-19（`receipt-ocr-job-7vs54`）は明細 263（成功 117・要手入力 146）。
  - Vision: PDF は全 236 ページ、16 本が 5 ページ超で、全ページを頼めている（`全 N ページ` の行）。ただし **53 ページ（28 本）が Vision の `Bad image data.`** で文字なし（(a)(b) とも同じ＝毎回起きる）。12-19 に 0 ページだった 1 ページの PDF 5 本の理由もこれ。Gemini の画像からの読みはそのページも読めている。
  - もう 1 人: (a) 呼んだファイル 50・合った明細 195、(b) 50・226。
- §8 の 3（答え合わせ）: 利用者が直した「入力用」（リンク付き 481 行・70 本）とファイルごとに照らした（ログの控えは各読みの先頭 10 件までなので、枚数と金額の合計で）。
  - 明細が 10 件以下で全部の金額が見える 55 本のうち、金額の合計が出納帳と合ったのは (a) 48 本・(b) 46 本。
  - 枚数が出納帳の幅（日付＋取引先の数〜行の数）から外れたのは (a) 10 本・(b) 11 本。多くは出納帳の側の事情（7 月の 1 本はリンク無しで手入力された行がある・4 月の 2 本はリンクが入れ替わっている疑い＝12-20 利用者「直さなくてよい」）と、請求書の明細の分け方の違い（全部が manual予定）。
  - 誤って自動になりそうなもの: (a) で JPG 1 本の 1 枚を 2 行に分けて両方 success予定（合計は合う。(b) は 1 行で正しい）。2 月の 1 本で出納帳に無いと見えた 1 枚（(a)(b) とも success予定）は、12-20 利用者の確認で記帳済み＝読みの誤りではない（Claude の照らしの見落とし）。
  - 見立て: high は良くならない（success が減り manual が増え、仕入れの PDF 3 本で 1 枚を何行にも分けた）。推しは今の既定（`AI_PDF_MEDIA_RESOLUTION` なし）のまま。
- §8 の 4: **12-20 利用者の決定「既定のままでいい」**＝`AI_PDF_MEDIA_RESOLUTION` は既定なしのまま。`load_config` の既定を変えるコミットは要らない（コードの変更なし）。これで §8 は終わり。
- 記録だけ（§9 に足す候補）: Vision の `Bad image data.` のページ（毎回同じ）。直すなら PDF をページの画像にしてから Vision に送る（新しい依存が要る＝利用者の了解）。壊れた JSON（途切れでない `parse_error`）はまれに起きる＝読み直し 1 回を足すかは別に決める。
