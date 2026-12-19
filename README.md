# レシート OCR・AI 仕訳システム

「現金自動記帳マスター」スプレッドシートを起点に、複数顧客のレシートを一括処理する Cloud Run Job。

## 実行モード（Apps Script 連携）

スプレッドシート側の Apps Script メニューから Cloud Run Job を呼ぶ際、
以下の環境変数を override で渡すことで動作を切り替えます。

### `RUN_MODE`

| 値 | 動作 |
|----|------|
| `prod`（既定） | 実書き込みあり / 【済】 リネームあり / マスター F・I 列更新あり |
| `validate` | 書き込み一切なし。OCR・AI抽出・補正・amount_validation・retry 判定までは行い、結果件数だけログに出す |

`validate` は内部的に `dry_run=True` を立て、以下を **すべてスキップ** します:
- 入力用タブへの書き込み
- 【済】リネーム
- 処理管理シートへの reservation/written/manual_entry 反映
- マスター F・I 列の状態更新（「処理中」「完了」「エラー」も書かない）

### `TARGET_SCOPE` / `TARGET_ROW`

| 値 | 動作 |
|----|------|
| `TARGET_SCOPE=all`（既定） | マスター全行を対象 |
| `TARGET_SCOPE=selected` + `TARGET_ROW=N` | マスターの行番号 N の顧客のみ対象 |

`selected` のときの注意:
- `TARGET_ROW` は必須（数字文字列、1以上）
- 該当行が見つからない場合 / 顧客名が空欄の場合はエラー終了
- ヘッダー行（既定では行 1）は処理対象に含まれない

### `TARGET_SCOPE=direct`（画面からの現金レシート記帳）

マスターを読まず、渡された 1 つのフォルダと 1 つの出納帳だけを記帳します（仕様 [docs/spec_cash_integration.md](docs/spec_cash_integration.md) 4.1・4.2）。

| 変数 | 必須 | 説明 |
|------|------|------|
| `TARGET_SCOPE=direct` | Yes | `direct` を指定 |
| `TARGET_FOLDER_ID` | Yes | 現金レシートのフォルダ ID（`^[A-Za-z0-9_-]{10,100}$`） |
| `TARGET_CASHBOOK_ID` | Yes | 現金出納帳のスプレッドシート ID（同じ形） |
| `RUN_REQUEST_ID` | Yes | 画面が作る UUID（`^[0-9a-f-]{36}$`） |
| `TARGET_LABEL` | | ログ用の顧客 ID（`^[A-Za-z0-9_-]{0,40}$`。名前は入れない） |

- `MASTER_SPREADSHEET_ID` は不要。マスターの読み書きはしません。
- `TARGET_ROW` とは同時に指定できません。`direct` でないときに `TARGET_FOLDER_ID` / `TARGET_CASHBOOK_ID` を渡すと起動時に終了コード 1 になります（渡し間違いで全顧客が動くのを防ぐため）。
- フォルダ ID・出納帳 ID・要求 ID の形が違うときも、何も読まず・書かずに終了コード 1 になります。例外の文に値は出しません。
- 実行の名前は Cloud Run の `CLOUD_RUN_EXECUTION`、無ければ `local-<uuid4>` です（`RuntimeConfig.execution_name`）。`CLOUD_RUN_TASK_INDEX` があるときは `<実行>:<番号>` になります。
- `RUN_MODE=compare` はこれらの変数を見ません。

### 同時の記帳の止め（「実行状況」タブ）

同じ出納帳を 2 つの実行（画面とメニュー、画面と画面、メニューとメニュー）が同時に記帳しないよう、出納帳の「実行状況」タブに 1 実行 = 1 行の名乗りを書きます（仕様 4.3・4.5）。

- あとから来た実行は、自分より上に生きている名乗りがあれば 1 マスも書かず、自分の行を `yielded` にして譲ります（`CashbookBusyError`）。
- 最後の合図から 20 分を過ぎた名乗りは無効です。
- 書き込みの直前に合図を書きます（60 秒に 1 回まで）。最後に書けた合図から 10 分を過ぎていたら、次の書き込みをせずに止まります（`RunLockLostError`）。
- `validate`（dry_run）は名乗りません。
- タブ名は固定で `実行状況`（`SheetsConfig.run_lock_sheet_name` の既定。環境変数では変えません）。見出しが違えば何も書かずに止まります。

### Apps Script からの呼び出し例

| メニュー | env override |
|---------|-------------|
| 検証：選択行だけ | `RUN_MODE=validate, TARGET_SCOPE=selected, TARGET_ROW=13` |
| 検証：全顧客 | `RUN_MODE=validate, TARGET_SCOPE=all` |
| 本番：選択行だけ | `RUN_MODE=prod, TARGET_SCOPE=selected, TARGET_ROW=13` |
| 本番：全顧客 | `RUN_MODE=prod, TARGET_SCOPE=all` |

### 型の比較（`RUN_MODE=compare`）

答えの分かったテスト用レシートで Gemini の型と、もう 1 人の読み手（Anthropic・OpenAI）、読み手の組み合わせ（形）を比べるモード。仕様は [docs/spec_model_compare.md](docs/spec_model_compare.md)・[docs/spec_reader_compare.md](docs/spec_reader_compare.md)。

- マスター・出納帳には触れない。Drive は読取り専用で、【済】も付けない。書くのは `COMPARE_RESULT_SPREADSHEET_ID` の表だけ
- 実行は Cloud Console の「オーバーライドして実行」から。`RUN_MODE=compare`・`COMPARE_RESULT_SPREADSHEET_ID`・`COMPARE_FOLDER_IDS`・`COMPARE_RUN_LABEL` を入れ、タスクのタイムアウトを 3600 秒にする。**`RUN_MODE=compare` を書き忘れると本番の記帳が動く**（`COMPARE_` の値が残っていれば止まる）
- 表には「答え」「答え_複数」「結果_<ラベル>」「OCR_<ラベル>」「集計_<ラベル>」「形_<ラベル>」「形の明細_<ラベル>」のタブができる。答えを確かめたら `COMPARE_STEP=score` で集計し直す
- `AI_MODEL`（既定 `gemini-3.5-flash-lite`）・`AI_PROMPT_VERSION`（`v1` / `v2` / `v3`、既定 `v3`）で型と指示文の版を選ぶ。`v3` は `v2` に計算の 4 欄（`pretax`・`tax`・`tendered`・`change`）の説明を足したもの。比較の指示文の既定も `v3`（2026-11-25 から）なので、それより前のラベルを続きから流すときは `AI_PROMPT_VERSION` を明示する（版が混ざらないように）
- `COMPARE_READERS`（カンマ区切り。各要素は `型名` か `型名@考える量`）でもう 1 人の読み手を足す。`gemini-` は Google、`claude-` は Anthropic、`gpt-` は OpenAI。**画像からだけ**を読み、結果タブには方式 `画像から` の行だけを作る。`COMPARE_MODELS` と同じ要素は書けない。Anthropic・OpenAI の `@考える量` は `low` / `medium` / `high` だけ
- `COMPARE_FORM_BASE` は「形」の主の読み手（既定は `COMPARE_MODELS` の最初）。`COMPARE_OCR_PRICE_PER_PAGE_USD`（既定 `0.0015`）は Vision の 1 ページの費用、`COMPARE_READER_MAX_TOKENS`（既定 `8192`）は Anthropic・OpenAI の出力の上限
- `COMPARE_JUDGES`（カンマ区切り）で審判を足す。`gemini-decision-` は Google、`gpt-` は OpenAI の Decisions API。`@考える量` は書けない。合わない明細があるファイルだけ、ファイルごとに 1 回呼び、結果タブに方式 `審判` の行を残す。`COMPARE_MODELS`・`COMPARE_READERS` と同じ型名は書けない
- `COMPARE_JUDGE_THRESHOLDS`（既定 `0.70,0.90,0.97`）は形 C の下限 θ（0.50〜0.99、1〜5 個）。`COMPARE_JUDGE_IMAGE_RESOLUTION`（既定 `high`）は Google の審判に渡す画像の細かさ（`low` / `medium` / `high` / `ultra_high`）。審判の答えから表の値を作らない（表の値は主の画像からの読みのまま。自動にするかだけを決める）
- `ANTHROPIC_API_KEY`・`OPENAI_API_KEY` は `COMPARE_READERS` にその会社の型を書いたときだけ必要。審判は Google が `GEMINI_API_KEY`、OpenAI が `OPENAI_API_KEY`。空なら比較は何も呼ばずに終了コード 1（score は鍵なしで動く）。本番（`prod` / `validate`）は審判を import しない・Decisions API へ送らない
- 「形_<ラベル>」は `今（両読み）`・`A2`・`B`・`C` ごとの 正しく自動・誤って自動・要確認・費用。「形の明細_<ラベル>」は 1 ファイル × 1 つの形の判定。どちらも毎回消して書き直す（RAW）。`COMPARE_STEP=score` は API も Drive も呼ばず、保存された結果から形を計算し直す
- `AI_FLOW`（`text_first` / `dual`）で本番の流れを選ぶ。既定は `dual`。比較ではこの設定に関係なく、結果に方式 `両読み`（画像からの読みと文字からの読みを照らし、合った明細だけを自動とする）の行も出す
- `AI_SECOND_READER`（`型名` / `型名@考える量` / `none`）で、両読みで合わない明細があるファイルだけ、もう 1 人が画像から 1 回読む（形 B）。既定は `gemini-3.8-flash`（考える量は `AI_THINKING_LEVEL` の値、既定 `low`）。`none`（大文字小文字を問わない）で切にする。`gemini-` で始まる型だけで、`AI_MODEL` と同じ型は使えない（`AI_MODEL=gemini-3.8-flash` にするときは、`AI_SECOND_READER=none` か別の型も書く。書かなければ起動時に終了コード 1）。表に書く値は主の画像からの読みのまま。`AI_FLOW=text_first` と比較では使わない
- `AI_THINKING_LEVEL`（`minimal` / `low` / `medium` / `high` / `none`）で考える量を選ぶ。既定は `low`、`none` は考える量（`thinking_config`）を送らない。比較で `COMPARE_MODELS` の要素に `@考える量` が無いときもこの値に従う
- `AI_MAX_TOKENS`（既定 `32768`、1〜65536）は AI の出力の上限（考える分を含む）で、主ともう 1 人の両方に効く。答えの文が上限で途中で切れて JSON にならないときは失敗の種類が `truncated`（ログの step は `ai_truncated`）になり、明細は作らない（今までどおり要確認）。考える分だけで上限に達して答えの文が無いときは、今までどおり `api_error`。`AI_PDF_MEDIA_RESOLUTION`（`low` / `medium` / `high` / `none`、既定は送らない＝型の既定）は Gemini が PDF を画像から読むときだけの細かさ。比較では出力の上限は今までどおり既定 `2048`、`AI_PDF_MEDIA_RESOLUTION` は読まない
- 以前の動きに戻すときは `AI_MODEL=gemini-2.5-flash`・`AI_PROMPT_VERSION=v1`・`AI_FLOW=text_first`・`AI_THINKING_LEVEL=none` を渡す。もう 1 人だけ切にして第 2 版に戻すときは `AI_SECOND_READER=none`・`AI_PROMPT_VERSION=v2` を渡す
- 「答え_複数」タブは、1 つのファイルに複数のレシートが入っているときだけ使う。`fileId` / `ファイル名` / `ファイル` / `番号` / `正解_日付` / `正解_金額` / `正解_税率` / `正解_店名` / `メモ` の見出しで、1 枚 = 1 行（`番号` の順）。1.6 までの `ファイル` の無い 8 列でもよい。`メモ` より右は自由に使ってよく、道具は読まない・書かない。行が無いファイルは「答え」の 1 行を 1 枚分の答えとして使う
- 「答え」タブは A〜P 列が見出し。P 列より右は自由に列を足してよい（見出しの検査も読み書きも A〜P だけ）
- 結果タブの見出しの最後は `明細JSON`。`明細JSON` が無い古い形の結果タブは、collect の続きからも score も止まる。新しい `COMPARE_RUN_LABEL` で collect からやり直す

### ログ出力

ジョブ開始時:
```
ジョブ開始: run_mode=validate, target_scope=selected, target_row=13, 対象顧客数=1
selected mode: 対象顧客 row=13 name='テスト株式会社'
```

ファイル単位 (validate):
```
VALIDATE: receipt.jpg → success予定=1, low_conf予定=0, manual予定=0 (total 1 明細, ...)
```

ジョブ終了時 (validate):
```
VALIDATE 集計: success予定=5, low_conf予定=1, manual_entry予定=2, skipped=0, error予定=0
```

## アーキテクチャ

```
現金自動記帳マスター (Google Sheets)
    │  各行 = 1顧客
    │  D列 = レシートフォルダURL
    │  G列 = 出納帳URL（空なら自動作成）
    │  H列 = 種別（個人/法人）
    │
    ▼
Cloud Run Job (Python 3.11)
    ├── マスター読み込み → 対象顧客抽出（記帳区分=当方記帳）
    │
    │  ── 顧客ごと ──
    │  ├── G列空 → テンプレートコピーで出納帳自動作成
    │  ├── Drive API でレシート取得
    │  ├── Cloud Vision OCR → Gemini AI → 業務ルール補正
    │  ├── 出納帳へ書き込み（reservation_id / written 状態管理）
    │  └── マスター F列/I列 更新
    │
    └── Google Sheets (顧客ごとの出納帳)
          ├── 現金出納帳（テンプレートから作成）
          ├── 処理管理（自動作成）
          └── AI詳細ログ（自動作成）
```

## マスターシートの列仕様

| 列 | index | フィールド | 説明 |
|----|-------|-----------|------|
| A  | 0     | 顧客名 | |
| B  | 1     | 担当者 | |
| C  | 2     | 記帳区分 | 「当方記帳」のみ処理対象 |
| D  | 3     | フォルダURL | **必須**: レシート保存先 Drive フォルダ |
| F  | 5     | 状態 | 処理結果（自動更新、下記参照） |
| G  | 6     | シートリンク | **必須**: 既存の現金出納帳URL（空ならスキップ） |
| H  | 7     | 種別 | 個人/法人（参考情報。処理には使わない） |
| I  | 8     | 最終処理日時 | ISO 8601（自動更新） |

> **重要**: 現金出納帳は**事前に手動で作成**してください。
> Cloud Run Job は既存の出納帳への記帳のみを担当し、新規作成は行いません。
> G列が空の顧客は `スキップ / シートURL未設定` として処理されます。

## 処理フロー

1. マスターシートを読み込み
2. 記帳区分=「当方記帳」の行だけ処理
3. G列（シートURL）が未設定なら「スキップ / シートURL未設定」として F列/I列 を更新しスキップ
4. D列のフォルダURLから**配下のレシートファイルを再帰的に取得**（月別/用途別サブフォルダも対象）
5. 各レシートを OCR → AI → 補正 → 出納帳書き込み
6. 顧客ごとの処理結果を集計し、マスター F列/I列 を更新

### マスター F列の状態表示ルール

顧客ごとに成功/低信頼/手入力/エラーを集計し、状態文字列を生成。

| 結果 | F列の値 |
|------|--------|
| 成功のみ | `完了 / 成功3` |
| 成功＋手入力あり | `要確認 / 成功2 / 手入力1` |
| 成功＋低信頼あり | `要確認 / 成功1 / 低信頼2` |
| 全件スキップ / ファイルなし | `完了（対象なし）` |
| 全件エラー | `エラー / 詳細はログ参照` |
| 成功＋エラー混在 | `要確認 / 成功1 / エラー2` |
| G列未設定 | `スキップ / シートURL未設定` |
| D列未設定 | `スキップ / フォルダURL未設定` |
| 例外発生 | `エラー: メッセージ` |

## 現金出納帳の事前作成（手動運用）

Cloud Run Job は新規の出納帳を作成しません。
新規顧客については、以下の手順で**事前に手動で**出納帳を用意してください。

1. テンプレートの現金出納帳スプレッドシートを手動でコピー
2. ファイル名を `【顧客名】現金出納帳` にする（命名は自由だが推奨）
3. **記帳対象タブ（既定: `入力用`）の存在を確認**。rename は不要
4. スプレッドシートをサービスアカウントに「編集者」として共有
5. URL をマスターシートの G列に記入

## 記帳対象タブ名

**記帳対象タブ名は `入力用` で固定**です。ファイル名とは別の概念です。

| 概念 | 例 |
|------|----|
| スプレッドシートのファイル名 | `【テスト】現金出納帳` |
| **記帳対象タブ（シート）名** | **`入力用`**（固定） |
| その他のタブ | `取込用`, `処理管理`, `AI詳細ログ` など |

- 参照するタブ名は `CASHBOOK_SHEET_NAME` 環境変数で変更可能（既定: `入力用`）
- タブの自動 rename や名前解決のフォールバックは行わない
- タブが存在しない場合はエラーになるので、テンプレート側で `入力用` タブを用意しておくこと

## 現金出納帳の列マッピング

| 列 | フィールド | 備考 |
|----|-----------|------|
| A  | ファイルリンク | |
| B  | 日付 | |
| C  | 勘定科目コード | `CASHBOOK_ACCOUNT_CODE_MAP` にコードがあれば書き込み、なければ触らない |
| **D** | **保護+数式コピー** | **既存関数列（例: コードから科目名を引く VLOOKUP）** |
| F  | 取引先 | |
| G  | 税区分 | |
| K  | 摘要 | 通常は AI 抽出結果。失敗時は `※要手入力`（短文固定） |
| M  | 支出金額 | `支払い` 欄。is_expense=False の場合は書かない。要手入力行では、両読みで読み手の間で金額が合った行だけ書く（下記） |
| **N** | **保護+数式コピー** | **既存関数列** |
| O  | エラー詳細 | **要手入力行の場合のみ**、失敗理由の詳細を書き込む |

> **注意**: 上記は実運用シートに合わせた既定値です。`CASHBOOK_COLUMN_MAP` で全面的に変更可能。

### 要手入力行の書き込み先

要手入力行（manual_entry）でも、AI が候補を出している項目は**必ず書き込みます**。
金額（M列）だけは信用できないため書き込まれません。ただし両読み（`AI_FLOW=dual`）の
要確認の行で、読み手の間で金額が合った行だけは M列に金額を書きます（下記）。

| 列 | 内容 | 例 |
|----|------|----|
| A | ファイルリンク | `https://drive.google.com/…` |
| B | 日付候補 | `2026-04-23` |
| C | 勘定科目コード（Q:R 解決可能なら） | `524` |
| F | 取引先候補 | `ABC商店` |
| G | 税区分候補 | `課税仕入10%` |
| K | **要確認ラベル + 摘要候補** | `※金額要確認 / 文具購入` |
| M | （原則は書かない。読み手の間で金額が合った行だけ書く＝下記） | — |
| O | **エラー詳細** | `金額検証NG (digit_inflation): ...` |

#### 読み手の間で金額が合った要確認の行（M列に書く）

両読みで、要確認になった行のうち次の**全部**を満たす行だけ、M列（支出金額）に
**主の画像からの金額**を書きます（仕様: [docs/spec_review_amount.md](docs/spec_review_amount.md)）。

- 主の画像からの明細があり、ラベルが `※明細数要確認`・`※再読取要確認` でない
- 金額が合った: 主の文字からの読み、またはもう 1 人の読みに同じ金額がある
  （`reconcile` の `※日付要確認`）
- 主の画像からの金額が 1 以上の整数で、支出の明細（is_expense）
- Vision の文字があり、先頭 1 桁の読み違いの疑い（`digit_inflation`）に掛からない
- そのファイルに番号 0 以上の処理済みの印が無い（読み直しのファイルには書かない）
- そのファイルで主の画像から読んだ同じ金額の枚数が、裏付けに使う読み手（主の文字からか、もう 1 人）
  が読んだ同じ金額の枚数以下（裏付けに使う読み手の枚数より多ければ、その読み手を裏付けにした行は M列を
  書かない。どちらが本物か決められないため）

こうした行は要確認のまま（`【済】` は付かない）で、K列のラベルは `※日付要確認`、
O列と AI 詳細ログのメモの後ろに `／金額は読み手の間で一致（M 列に記入）` が付きます。
金額が食い違う行・桁の疑いの行・読み直しの行は、今までどおり M列を書きません。

要確認の行を書いた後に、状態や AI 詳細ログの書き込みが失敗しても、その明細は処理済み
（`manual_entry`）として扱い、次の実行でもう一度記帳しません（ログは例外の型の名前だけ）。

### 要確認ラベルの種類

K列冒頭に付くラベルは検証結果に応じて変わります（[`build_review_label`](src/rules/amount_validation.py)）:

| 状況 | ラベル |
|------|------|
| amount_validation = `digit_inflation` / `missing_in_ocr` | `※金額要確認` |
| 低信頼（confidence < 閾値）のみ | `※内容要確認` |
| 金額NG + 追加要素（例: 勘定科目疑い） | `※金額・勘定科目要確認` |
| OCR失敗 / AI抽出失敗等 | `※要手入力` |

`CASHBOOK_ERROR_DETAIL_COLUMN` で O列を変更可能（既定: 14 = O列）。
通常の正常記帳行では O列は触りません。
C列（勘定科目コード）も変換表にエントリが無ければ触らないので、既存数式/値は保護されます。

### レシート取得（再帰探索）

D列に指定されたフォルダ配下のレシートは **再帰的に** 取得します。

- 月別フォルダ / 現金使用分フォルダなどサブフォルダ内のレシートも対象
- 画像（JPG/JPEG/PNG）と PDF のみ取得
- ショートカット（`application/vnd.google-apps.shortcut`）は辿らない
- 同一ファイル ID は重複排除（複数の親に配置されているファイルでも1度だけ処理）
- 循環参照は訪問済みフォルダの記録で検出
- 探索フォルダ数の上限は 100（暴発防止）

### 処理対象外ファイル

ファイル名が `[済]` または `【済】`、`【重複】` で始まるファイルは **どのサブフォルダにあっても** 処理対象から除外されます。
`[済]` / `【済】` の除外プレフィックスは `EXCLUDED_FILE_NAME_PREFIXES` 環境変数で変更可能です。
`【重複】` はこの値にかかわらず常に除外されます。

### 重複したレシート

同じレシートを二度スキャンしたものを、二重に記帳しないための仕組み（仕様: [docs/spec_duplicates.md](docs/spec_duplicates.md)）。

- **同じファイルの中**で 2 枚目以降が同じ証憑（日付・金額・店名が同じで、時刻やレシート番号で別と示せない）のときは、記帳したうえで O 列（`CASHBOOK_ERROR_DETAIL_COLUMN`）に `同じ内容の行があります（二重スキャンかも）` と書きます。最初の 1 枚には書きません。
- **別のファイル**の記帳済み・記帳中の明細と同じ証憑のときは、その明細を記帳せず、処理管理に状態 `duplicate` の記録を 1 行書きます。`duplicate` の明細は次の実行で読み直しません。
  - ファイルの全部が重複なら、ファイル名の頭に `【重複】` を付けます（`【済】` は付けない）。
  - 一部だけ重複なら、残りを今までどおり記帳します（`【済】` の条件も今までどおり）。
  - Drive の説明欄に `重複: <番号> 枚目 → 重複元 <ファイル名> <リンク>（<番号> 枚目）` を、既存の文を消さずに足します（同じ文は二度足さない）。
- 処理管理タブの L〜Q 列に `receiptDate` / `receiptTime` / `amount` / `vendor` / `receiptNo` / `duplicateOf` を足します。L1 から右が空なら見出しを書き足し、違う見出しがあればその顧客は何も書かずに止まります。
- AI の第 2 版の指示文は `time`（`HH:MM`）と `receipt_no`（レシート番号など）も読みます。第 1 版の指示文は変わりません。
- 戻すとき: この機能より前のコードに戻すと `【重複】` のファイルと `duplicate` の明細が読み直されて記帳されます。戻すときは Cloud Run の環境変数に `EXCLUDED_FILE_NAME_PREFIXES=[済],【済】,【重複】` を入れてください。

### 成功後の自動リネーム（【済】付与）

正常記帳が完了したファイルは、Cloud Run Job が Drive 上で **ファイル名先頭に `【済】` を自動付与** します。

付与条件:
- そのファイルから作った全明細が **success または low_confidence** で記帳完了
- manual_entry / error が1件も発生していない
- dry_run ではない
- 既に `[済]` / `【済】` / `【重複】` で始まる場合は二重付与しない

このため、**次回実行時は自動的に処理対象から外れ**、多重記帳を防ぎます。

> リネームには Drive API の `files.update` が必要なため、DriveClient は `https://www.googleapis.com/auth/drive` スコープを使用します（読み書き両方）。サービスアカウントは Drive フォルダとファイルに対し「編集者」で共有されている必要があります。

### 業務ルール補正（勘定科目の自動補正）

`src/rules/corrections.py` に定義されたキーワードルールで、AI が返した勘定科目を上書き補正します。判定対象は `description` と `vendor` を結合したテキスト。

主なルール（一部）:

| キーワード | 勘定科目 |
|-----------|---------|
| ガソリン / 給油 / ENEOS / 出光 など | 車両費 |
| 駐車場 / パーキング / タイムズ | 旅費交通費 |
| 高速 / ETC / NEXCO | 旅費交通費 |
| タクシー / JR / Suica | 旅費交通費 |
| 郵便 / レターパック / 切手 | 通信費 |
| 宅急便 / 宅配便 / ゆうパック / ヤマト / 佐川 / クロネコ | 荷造運賃 |
| 収入印紙 | 租税公課（税区分=非課税） |
| コピー / 印刷 | 雑費 |
| 文具 / ボールペン / ノート | 消耗品費 |
| 弁当 / お弁当 / 弁当代 / お弁当代 | 会議費 |
| **重量税 / 自賠責 / 車検 / 運輸支局 / 陸運局 / 検査登録 / 継続検査 / 自動車** | **車両費** |
| 駐輪場 | 旅費交通費 |
| 駐車場代 / 駐輪場代（摘要の先頭） | 旅費交通費（税区分=課税仕入10%） |
| ガソリン代（摘要の先頭） | 車両費 |
| 電車代 / 新幹線代 / バス代 / タクシー代 / 有料道路代（摘要の先頭） | 税区分=課税仕入10% |
| 切手 | 課税仕入10%（同じ行に印紙があるとき・小切手は除く） |
| 車検・自動車の文脈の印紙（重量税 / 自賠責 / 車検 / 運輸支局 / 陸運局 / 検査登録 / 継続検査 / 自動車） | 税区分=対象外（勘定科目は車両費） |
| 梱包資材代（摘要の先頭） | 消耗品費 |
| 配送料（摘要の先頭） | 荷造運賃 |

**車関連の印紙代の扱い**: 「車検」「運輸支局」など車関連文脈を含む印紙代は、収入印紙→租税公課ルールの後に車両費へ上書きされます。一般的な印紙（コンビニ・郵便局など車関連文脈なし）は租税公課のままです。

> **補正の優先順位**: `CORRECTION_RULES` のリスト順に適用され、**後のルールが前のルールの結果を上書き**します。たとえば AI が「消耗品費」と判定したレシートでも、摘要に「弁当」が含まれていれば最終的に「会議費」に補正されます（弁当ルールはリスト末尾に配置）。

### OCR フォールバック

primary OCR の結果が弱い場合、自動的に第2 OCR を試して良い方を採用できます。

| 環境変数 | 既定 | 用途 |
|---------|------|------|
| `OCR_ENGINE` | `vision` | 主 OCR エンジン |
| `OCR_FALLBACK_ENGINE` | （無し） | フォールバック先（例: `vision_document`） |
| `OCR_FALLBACK_CONFIDENCE_THRESHOLD` | `0.6` | primary がこの値未満なら fallback を試す |

**現在用意されているエンジン**:
- `vision` — 通常の `text_detection`（速い・コスパ良い）
- `vision_document` — `document_text_detection`（手書き文字にやや強い、PDF と同じ精緻モード）

**判定ロジック**: primary がエラー / 空テキスト / `confidence < threshold` のいずれかなら fallback を実行し、より高 confidence の結果を採用。fallback が逆に劣化していれば primary を維持。

**注意**: amount_validation NG（金額誤読疑い）時の追加再 OCR は将来拡張点として残しています。現状は OCR confidence ベースの自動 fallback のみ。

### AI 抽出 retry（0件 / parse_error 時）

初回 AI 抽出が **0 明細** または **JSON パース失敗** だった場合、
Gemini multimodal で画像/PDFから再抽出を試みます（amount_validation NG retry とは**別系統**）。

```
Vision OCR → 初回 AI抽出
              ├─ items 取れた → amount_validation へ進む
              └─ 0件 / parse_error
                  ↓ ENABLE_EXTRACTION_RETRY=true
                  Gemini 抽出 retry（画像/PDF から直接、ファイル内1回）
                      ├─ items 取れた → amount_validation へ進む
                      └─ なお 0件   → 抽出失敗 manual_entry（※AI抽出要確認 等）
```

抽出 retry が成功して amount_validation も走った場合、
**そこで amount NG だったら更に既存の amount_validation retry が動く**こともあります。
ただし呼び出されるのは依然として「ファイルあたり 1 回まで」で、
抽出 retry を実行済みであれば amount_validation retry は同じ extract_from_file を**呼ばずに**再判定します
（同一ファイルへの API 連打防止）。

実際の流れ:
- `Vision → 初回0件 → 抽出retry成功 → amount OK → success`
- `Vision → 初回1件で amount NG → amount retry成功 → success`
- `Vision → 初回0件 → 抽出retry成功 → amount NG → amount retry → ...`

要手入力ラベル:
- 抽出失敗（OCR が空） → `※OCR/抽出要確認`
- 抽出失敗（retry も0件 / parse_error） → `※AI抽出要確認`
- それ以外（API例外など） → `※抽出失敗要確認`
- 金額NGによる manual_entry → `※金額要確認`（既存）

### 金額検証 NG 時の Gemini 再抽出

金額検証 (`amount_validation`) が `digit_inflation` または `missing_in_ocr` で NG になったとき、
**そのまま manual_entry にせず、Gemini multimodal に画像/PDFを直接渡して再抽出**します。

```
Vision OCR → AI抽出 → amount_validation
                          ├─ OK   → 通常書き込み
                          └─ NG   → Gemini 再抽出（画像/PDF 直接）
                                       └─ 再 amount_validation
                                            ├─ OK → Gemini 結果で書き込み
                                            └─ NG → manual_entry（候補は維持）
```

**ポイント**:
- 再抽出は **ファイルあたり 1 回のみ**（NG 明細が複数あっても同一 retry 結果から取り出す）
- primary が OK の明細は触らない（safety first）
- `ENABLE_AMOUNT_VALIDATION_RETRY=false` で無効化可能（既定 `true`）
- `OCR_FALLBACK_ENGINE` の confidence-based fallback とは独立（別軸の対策として共存）

**AI詳細ログの memo**:
- `retry=no | amount_status=ok | adopted=primary` （正常）
- `retry=gemini_image | amount_status=digit_inflation→ok | adopted=retry` （再抽出採用）
- `retry=gemini_image | amount_status=missing_in_ocr→missing_in_ocr | adopted=primary` （再抽出却下、manual_entry 行き）

### 金額バリデーション

AI が返した amount は **OCR 生テキストの金額候補と突合**され、不整合なら confidence が高くても manual_entry に回されます。

検出ロジック:
- OCR テキストから `¥1,600` / `1,600円` / `1600` / `1,234` 等の数値を抽出
- AI amount と一致すれば `status=ok`
- `str(ai_amount)[1:]` が候補にあれば `status=digit_inflation`（先頭1桁誤読疑い、例: OCR`¥` を `4` と誤読）
- そもそも候補に無ければ `status=missing_in_ocr`
- `digit_inflation` / `missing_in_ocr` は自動的に **manual_entry 行**（K列=`※要手入力`、O列=詳細）として書かれ、`【済】` 付与もスキップ

この防御により、例えば実際 1,600 円の手書き領収証が OCR で 41,600 と読まれても、AI の confidence が高くても記帳前に止まります。

### 勘定科目コード変換（シート内 Q:R 参照）

C列の勘定科目コードは、**記帳対象タブ内の Q:R 対応表**から引きます。

| 列 | 役割 |
|----|------|
| Q  | 勘定科目コード |
| R  | 勘定科目名 |

- AI が抽出した勘定科目名を R列の値と照合
- 照合の**前に** `account_alias_map` で表記揺れを正規化（後述）
- 一致した行の Q列コードを C列へ書き込む
- **一致しなければ C列は触らない**（既存値/数式を保護）
- 列位置は `CASHBOOK_ACCOUNT_CODE_COLUMN` / `CASHBOOK_ACCOUNT_NAME_COLUMN`、開始行は `CASHBOOK_ACCOUNT_TABLE_START_ROW` で変更可能

顧客の出納帳スプレッドシート側で Q:R に勘定科目マスタを置いておいてください。

### 勘定科目の別名辞書（表記揺れ吸収）

AI が返す勘定科目名と R列の正規名で表記が違うことがあります。
Q:R を参照する前に `account_alias_map` で正規化します。

| AI出力（key） | R列の正規名（value） |
|--------------|---------------------|
| 接待交際費 | 交際費 |

既定は上記1件のみ。追加したいときは `CASHBOOK_ACCOUNT_ALIAS_MAP` 環境変数に JSON で全上書きします。

```bash
CASHBOOK_ACCOUNT_ALIAS_MAP='{"接待交際費":"交際費","外注費":"業務委託費"}'
```

辞書に無い勘定科目は従来通り**完全一致**で Q:R を引きます。どちらにもマッチしなければ C列は空欄のまま。

## ステータス遷移

```
reserved → written → success / low_confidence / manual_entry
reserved → expired (TTL超過)
reserved → error (書き込み失敗)
reserved → written (ジョブ開始時: 出納帳の行に同じファイルのリンクがある)
written が書けない → 行を書かない (まとめの道のみ。1明細ずつの道は行が先で、次の実行の始めに拾う)
written  → success (ジョブ復旧: 出納帳に値あり)
written  → expired (ジョブ復旧: 出納帳に値なし)
```

## 排他制御・重複防止

- 使用済み行: A/B/C列のいずれかに値 + reserved/written 行
- 競合検知: `reservation_id` ベース（同じ行に別UUIDがあれば競合）
- 重複防止: `fileId:receiptIndex` + written も再記入防止対象
- stale 回収: ジョブ開始時に `cleanup_stale_reservations` + `recover_stale_written`

## サービスアカウント

### 実行用: `receipt-ocr@PROJECT.iam.gserviceaccount.com`

必要権限:
- マスタースプレッドシートへの「編集者」共有
- 各顧客の出納帳への「編集者」共有（テンプレートコピー時に自動設定される）
- テンプレートスプレッドシートへの「閲覧者」共有
- `CASHBOOK_OUTPUT_FOLDER_ID` への「編集者」共有
- 各顧客の Drive フォルダへの「閲覧者」共有
- Secret Manager 読み取り

### デプロイ用: `github-actions-deploy@PROJECT.iam.gserviceaccount.com`

- `roles/run.admin`, `roles/artifactregistry.writer`, `roles/iam.serviceAccountUser`

## セットアップ

```bash
gcloud config set project PROJECT_ID
gcloud services enable vision.googleapis.com drive.googleapis.com \
  sheets.googleapis.com generativelanguage.googleapis.com \
  run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com

echo -n "KEY" | gcloud secrets create gemini-api-key --data-file=-

# ローカル開発用
mkdir -p credentials
gcloud iam service-accounts keys create credentials/service-account.json \
  --iam-account=receipt-ocr@PROJECT_ID.iam.gserviceaccount.com
```

### ローカル実行

```bash
python -m venv .venv && .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env  # 値を設定
pytest -v
DRY_RUN=true python -m src.main
python -m src.main
```

## Cloud Run デプロイ

```bash
gcloud artifacts repositories create receipt-ocr \
  --repository-format=docker --location=asia-northeast1

IMAGE="asia-northeast1-docker.pkg.dev/PROJECT_ID/receipt-ocr/receipt-ocr-job:latest"
docker build -t "${IMAGE}" . && docker push "${IMAGE}"

gcloud run jobs create receipt-ocr-job \
  --image="${IMAGE}" --region=asia-northeast1 \
  --service-account=receipt-ocr@PROJECT_ID.iam.gserviceaccount.com \
  --set-env-vars="MASTER_SPREADSHEET_ID=xxx,INDIVIDUAL_TEMPLATE_SPREADSHEET_ID=xxx,CORPORATE_TEMPLATE_SPREADSHEET_ID=xxx,CASHBOOK_OUTPUT_FOLDER_ID=xxx" \
  --set-secrets="GEMINI_API_KEY=gemini-api-key:latest" \
  --max-retries=1 --task-timeout=3600s --memory=512Mi

gcloud run jobs execute receipt-ocr-job --region=asia-northeast1
```

## 環境変数

| 変数 | 必須 | 既定 | 説明 |
|------|------|------|------|
| `MASTER_SPREADSHEET_ID` | Yes | | マスターシートID |
| `RUN_MODE` | | prod | `prod` / `validate`（Apps Script から override） |
| `TARGET_SCOPE` | | all | `all` / `selected` / `direct`（Apps Script・画面から override） |
| `TARGET_ROW` | selected時 | | マスター行番号（1-indexed） |
| `TARGET_FOLDER_ID` | direct時 | | 現金レシートのフォルダ ID |
| `TARGET_CASHBOOK_ID` | direct時 | | 現金出納帳のスプレッドシート ID |
| `TARGET_LABEL` | | | direct のログ用の顧客 ID（名前は入れない） |
| `RUN_REQUEST_ID` | direct時 | | 画面が作る UUID |
| `CLOUD_RUN_EXECUTION` | | | Cloud Run が入れる実行の名前（無ければ `local-<uuid4>`） |
| `CLOUD_RUN_TASK_INDEX` | | | Cloud Run が入れる番号。あると実行の名前が `<実行>:<番号>` になる |
| `GEMINI_API_KEY` | Yes | | Gemini API キー |
| `INDIVIDUAL_TEMPLATE_SPREADSHEET_ID` | — | | （将来用、現在は未使用） |
| `CORPORATE_TEMPLATE_SPREADSHEET_ID` | — | | （将来用、現在は未使用） |
| `CASHBOOK_OUTPUT_FOLDER_ID` | — | | （将来用、現在は未使用） |
| `GOOGLE_APPLICATION_CREDENTIALS` | ローカル | | SA キーパス |
| `MASTER_SHEET_NAME` | | シート1 | マスターシート名 |
| `MASTER_DATA_START_ROW` | | 2 | マスターデータ開始行 |
| `MASTER_TARGET_ENTRY_TYPE` | | 当方記帳 | 処理対象の記帳区分 |
| `CASHBOOK_OCCUPIED_CHECK_COLUMNS` | | 0,1,2 | 使用済み判定列 |
| `CASHBOOK_DATA_START_ROW` | | 5 | データ開始行 |
| `CASHBOOK_PROTECTED_COLUMNS` | | 3,13 | 保護列 |
| `CASHBOOK_FORMULA_COPY_COLUMNS` | | 3,13 | 数式コピー列 |
| `CASHBOOK_ERROR_DETAIL_COLUMN` | | 14 | 要手入力行のエラー詳細列（既定: O列） |
| `CASHBOOK_ACCOUNT_CODE_COLUMN` | | 16 | 勘定科目コード参照列（既定: Q列） |
| `CASHBOOK_ACCOUNT_NAME_COLUMN` | | 17 | 勘定科目名参照列（既定: R列） |
| `CASHBOOK_ACCOUNT_TABLE_START_ROW` | | 1 | 参照表の開始行 |
| `CASHBOOK_ACCOUNT_ALIAS_MAP` | | `{"接待交際費":"交際費"}` | 勘定科目の表記揺れ正規化（AI出力→R列名） |
| `EXCLUDED_FILE_NAME_PREFIXES` | | `[済],【済】,【重複】` | 処理対象外にするファイル名プレフィックス |
| `OCR_ENGINE` | | vision | 主 OCR エンジン |
| `OCR_FALLBACK_ENGINE` | | （無し） | フォールバック OCR（例: `vision_document`） |
| `OCR_FALLBACK_CONFIDENCE_THRESHOLD` | | 0.6 | この conf 未満で fallback 試行 |
| `ENABLE_EXTRACTION_RETRY` | | true | AI 抽出 0件 / parse_error 時の Gemini 再抽出 |
| `ENABLE_AMOUNT_VALIDATION_RETRY` | | true | amount_validation NG 時の Gemini 再抽出 |
| `AI_MODEL` | | gemini-3.5-flash-lite | Gemini モデル |
| `AI_PROMPT_VERSION` | | v3 | 指示文の版（`v1` / `v2` / `v3`） |
| `AI_THINKING_LEVEL` | | low | 主の読み手の考える量（`minimal` / `low` / `medium` / `high` / `none`） |
| `AI_FLOW` | | dual | 本番の流れ（`text_first` / `dual`） |
| `READ_WORKERS` | | 4 | 読みの並行の本数（1〜8）。`AI_FLOW=dual` のときだけ効き、比較では無視 |
| `WRITE_GROUP_FILES` | | 10 | 書き込みをまとめるファイル数（1〜20）。`AI_FLOW=dual` かつ `READ_WORKERS` 2 以上のときだけ効き、validate では効かない |
| `AI_SECOND_READER` | | gemini-3.8-flash | 形 B のもう 1 人の読み手（`gemini-` の型名か `型名@考える量`、`none` で切） |
| `AI_MAX_TOKENS` | | 32768 | AI の出力の上限（考える分を含む。1〜65536）。主ともう 1 人に効く。比較では既定 2048 |
| `AI_PDF_MEDIA_RESOLUTION` | | （送らない） | Gemini が PDF を画像から読むときの細かさ（`low` / `medium` / `high` / `none`）。PDF だけに効き、比較では読まない |
| `OCR_MAX_PDF_PAGES` | | 30 | Vision で読む PDF の上限のページ数（1〜200。1 回の要求は 5 ページまでなので 5 ページずつ読む）。比較では既定 5 |
| `AI_CONFIDENCE_THRESHOLD` | | 0.7 | 信頼度閾値 |
| `RESERVATION_TTL_MINUTES` | | 30 | 予約有効期限(分) |
| `DRY_RUN` | | false | 書き込みスキップ |
| `LOG_LEVEL` | | INFO | ログレベル |
