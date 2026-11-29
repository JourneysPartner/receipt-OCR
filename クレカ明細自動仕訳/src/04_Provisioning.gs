'use strict';

/**
 * 導入時の初期化（10.4）。
 *
 * マスタースプレッドシートに必須シート（4.6 検査2の対象）を作る。
 * **既にあるシートには触れない** ── 初期化のやり直しが既存データを消す
 * 事故を、構造的に不可能にしておく。
 *
 * ここで作るのはシートと1行目の見出しラベルだけである。列見出しの完全な
 * 整備は各シートを最初に使う機能が担い、検査2が見るのはシートの存在である。
 */

/**
 * シートごとの幅と先頭列ラベル。
 *
 * 幅はデータアクセス層が読む列数と一致させる（例：取引ログ45列）。
 * まだ読み手のいないシート（※印）は設計2.1の暫定値であり、当該機能の
 * 実装時に確定する。
 */
var MASTER_SHEET_SPECS_ = Object.freeze([
  {key: 'CUSTOMER_MASTER', width: 45, label: '顧客ID'},
  {key: 'COMMON_PARTNER_LIST', width: 6, label: '取引先ID'},
  {key: 'COMMON_PARTNER_DICT', width: 18, label: '辞書ID'},
  {key: 'CUSTOMER_PARTNER_DICT', width: 18, label: '辞書ID'},
  {key: 'CUSTOMER_PARTNER_LIST', width: 10, label: '取引先ID'},
  {key: 'PURPOSE_COMPLEMENT', width: 10, label: 'ルールID'},        // ※
  {key: 'CARD_FORMAT_MASTER', width: 37, label: '形式ID'},          // ※
  {key: 'PROCESS_LOG', width: 40, label: '実行ID'},
  {key: 'TRANSACTION_LOG', width: 49, label: '取引ID完全値'},
  {key: 'AUDIT_LOG', width: 15, label: '監査ID'},
  {key: 'REVIEW', width: 32, label: '要確認ID'},
  {key: 'PROCESS_LEASE', width: 10, label: 'リースID'},
  {key: 'PERMANENT_FILE_INDEX', width: 13, label: 'ファイルID'},
  {key: 'APPROVAL_REQUEST', width: 13, label: '申請ID'},
  {key: 'FORMAT_SAMPLE_INDEX', width: 31, label: 'サンプルID'},     // ※
  {key: 'FORMAT_SAMPLE_EXPECTED', width: 12, label: 'サンプルID'},
  {key: 'SYNC_LOG', width: 12, label: '同期ID'},                    // ※
  {key: 'FREEE_IMPORT', width: 12, label: 'バッチID'},              // ※
  {key: 'LOG_ARCHIVE_INDEX', width: 12, label: 'アーカイブID'},     // ※
  {key: 'CAPACITY_PROBE', width: 4, label: 'プローブ'},
  {key: 'SNAPSHOT_INDEX', width: 12, label: 'スナップショットID'},   // ※
  {key: 'ACCOUNT_LIST', width: 5, label: '科目コード'},
  {key: 'USAGE_ACCOUNT_DICT', width: 9, label: '言葉'}
]);

/** グリッドの列数を仕様幅まで広げる。値・数式には触れない。 */
function ensureSheetWidth_(sheet, width) {
  var current = sheet.getMaxColumns();
  if (current < width) {
    sheet.insertColumnsAfter(current, width - current);
    return true;
  }
  return false;
}

/**
 * 必須シートを作る。冪等 ── 既存シートの**値・数式には触れず**、無いものだけ
 * 作る。ただしグリッドの**列数**は仕様幅まで広げる（右端への空列追加のみ。
 * 縮めない）。実機の`insertSheet`は既定26列であり、広げないと取引ログ
 * （45列）や顧客マスター（38列）への書込が実機でだけ範囲外になる。
 *
 * @param {string=} spreadsheetId 省略時はマスター（4.6の解決順）
 * @return {{created: !Array<string>, existing: !Array<string>, widened: !Array<string>}}
 */
function provisionMasterSheets(spreadsheetId) {
  var spreadsheet = spreadsheetId
    ? SpreadsheetApp.openById(spreadsheetId) : masterSpreadsheet_();
  var created = [];
  var existing = [];
  var widened = [];

  MASTER_SHEET_SPECS_.forEach(function(spec) {
    var name = CONFIG.SHEET_NAMES[spec.key];
    var sheet = spreadsheet.getSheetByName(name);
    if (sheet) {
      existing.push(name);
    } else {
      sheet = spreadsheet.insertSheet(name);
      sheet.getRange(1, 1).setValue(spec.label);
      created.push(name);
    }
    if (ensureSheetWidth_(sheet, spec.width)) widened.push(name);
  });

  return {created: created, existing: existing, widened: widened};
}

/**
 * 取引単位インデックス・スナップショット用スプレッドシートの初期化。
 *
 * 4.6 検査11は、両者がマスターと**別の**スプレッドシートであり、
 * **容量プローブシートを持つ**ことを要求する。プローブが無いと、
 * 容量監視（INV-04）がそのスプレッドシートを見られない。
 */
function provisionAuxiliarySpreadsheet(spreadsheetId) {
  if (!spreadsheetId) {
    throw new TypeError('provisionAuxiliarySpreadsheet requires a spreadsheet id');
  }
  var master = resolveMasterSpreadsheetId_();
  if (master && String(spreadsheetId) === String(master)) {
    throw new TypeError(
      'The index/snapshot spreadsheet must differ from the master (check 11); ' +
      'sharing one file makes three uses compete for a single cell limit');
  }
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var name = CONFIG.SHEET_NAMES.CAPACITY_PROBE;
  if (spreadsheet.getSheetByName(name)) {
    return {created: [], existing: [name]};
  }
  var sheet = spreadsheet.insertSheet(name);
  sheet.getRange(1, 1).setValue('プローブ');
  return {created: [name], existing: []};
}

/**
 * 転記先シートの実ヘッダーを記述する（顧客登録の下調べ用）。
 *
 * エディタから実行し、ログを見て`registerTestCustomer`へ渡す列対応を
 * 決める。**シートには書き込まない。**
 */
function describeDestinationSheet(spreadsheetId, sheetName, headerRow) {
  var sheet = requireSheet_(SpreadsheetApp.openById(spreadsheetId), String(sheetName));
  var row = Number(headerRow) >= 1 ? Number(headerRow) : 1;
  var values = sheet.getRange(row, 1, 1, sheet.getMaxColumns()).getValues()[0] || [];
  var headers = [];
  values.forEach(function(value, index) {
    if (value === '' || value === null || value === undefined) return;
    headers.push({column: index + 1, letter: columnLetter_(index + 1), text: String(value)});
  });
  var report = {
    sheetName: sheet.getName(),
    headerRow: row,
    maxRows: sheet.getMaxRows(),
    maxColumns: sheet.getMaxColumns(),
    headers: headers
  };
  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/**
 * テスト顧客を顧客マスターへ登録する（顧客IDで冪等に上書き）。
 *
 * AE列（ヘッダー期待値）は**実物の転記先シートの現在のヘッダー行から生成**
 * する（4.22.1(1)の初期導入手順）。取引ID列はAE期待値に含めない（項目4）。
 *
 * freeeの実テンプレートのように「ヘッダーの下に入力禁止の仕切り行」がある
 * 場合は`dataStartRow`を渡す。顧客マスターAD列には**データ前最終行**
 * （`dataStartRow - 1`）を保存し、AE列の`row`に実ヘッダー行を保存する
 * （5.11の走査はAD+1から、4.22のヘッダー照合はAE.rowで行われる）。
 *
 * @param {!Object} config
 *   customerId, customerName, sourceFolderId, destinationSpreadsheetId,
 *   destinationSheetName, columns {B,F,I,K,M,txId},
 *   partnerListSheetName?, headerRow?（既定1）, dataStartRow?（既定headerRow+1）,
 *   rowScanExcludedColumns?（空き行判定除外列。既定値・数式が常在する列）,
 *   rowScanLastColumn?, reviewers?, admins?,
 *   partnerExemptPurposes?（取引先を空欄のままにしてよい使用用途。
 *     例 ["私用", "ふるさと納税", "振替"]）,
 *   customerCategory?（既定CORPORATE）, fiscalYear?
 */
function registerTestCustomer(config) {
  if (!config || !config.customerId || !config.customerName || !config.sourceFolderId ||
      !config.destinationSpreadsheetId || !config.destinationSheetName || !config.columns) {
    throw new TypeError('registerTestCustomer requires customerId, customerName, ' +
      'sourceFolderId, destinationSpreadsheetId, destinationSheetName, columns');
  }
  var columns = config.columns;
  ['B', 'F', 'I', 'K', 'M', 'txId'].forEach(function(key) {
    if (!Number.isInteger(columns[key]) || columns[key] < 1) {
      throw new TypeError('columns.' + key + ' must be a positive column number');
    }
  });
  var headerRow = Number.isInteger(config.headerRow) ? config.headerRow : 1;
  var dataStartRow = Number.isInteger(config.dataStartRow) ?
    config.dataStartRow : headerRow + 1;
  if (dataStartRow <= headerRow) {
    throw new TypeError('dataStartRow must be below headerRow');
  }
  var sheet = requireSheet_(
    SpreadsheetApp.openById(config.destinationSpreadsheetId),
    String(config.destinationSheetName));
  var headerValues = sheet.getRange(headerRow, 1, 1, sheet.getMaxColumns()).getValues()[0] || [];
  var lastHeaderColumn = 0;
  var cells = [];
  headerValues.forEach(function(value, index) {
    if (value === '' || value === null || value === undefined) return;
    lastHeaderColumn = index + 1;
    if (index + 1 === columns.txId) return;   // 項目4：取引ID列はAEと重ねない
    cells.push({column: index + 1, text: String(value), match: 'exact'});
  });
  if (!cells.length) {
    throw new MasterDataError('The destination header row ' + headerRow + ' is empty');
  }
  var rowScanLastColumn = Number.isInteger(config.rowScanLastColumn) ?
    config.rowScanLastColumn : Math.max(lastHeaderColumn, columns.txId);
  var operator = activeUserEmail_();
  var category = config.customerCategory || CUSTOMER_CATEGORY.CORPORATE;

  var row = Array(CUSTOMER_MASTER_COLUMNS_).fill('');
  row[0] = String(config.customerId);
  row[1] = String(config.customerName);
  row[2] = true;
  row[3] = String(config.sourceFolderId);
  row[5] = String(config.destinationSpreadsheetId);
  row[7] = String(config.destinationSheetName);
  row[8] = String(config.partnerListSheetName || '取引先一覧');
  row[9] = columns.B; row[10] = columns.F; row[11] = columns.I;
  row[12] = columns.K; row[13] = columns.M; row[14] = columns.txId;
  row[15] = VERSIONS.SHEET_SCHEMA;
  row[16] = String(config.reviewers || operator);
  row[17] = String(config.admins || operator);
  row[18] = 0;
  row[20] = CONFIG.REVIEW_SUMMARY.DEFAULT_SHEET_NAME;
  row[21] = '';
  row[23] = 0; row[24] = 0;
  // AD列＝データ前最終行。仕切り行がある場合はその行番号になり、
  // 5.11の空き行走査はその次（dataStartRow）から始まる。
  row[29] = dataStartRow - 1;
  row[30] = JSON.stringify({row: headerRow, allowExtraColumns: true, cells: cells});
  row[31] = '{}';
  row[32] = '{}';
  row[33] = rowScanLastColumn;
  row[34] = String(config.partnerListSheetName || '取引先一覧');
  row[35] = category;
  row[36] = config.fiscalYear === undefined || config.fiscalYear === null ? '' : config.fiscalYear;
  row[37] = config.rowScanExcludedColumns && config.rowScanExcludedColumns.length ?
    JSON.stringify(config.rowScanExcludedColumns) : '';
  row[38] = config.partnerExemptPurposes && config.partnerExemptPurposes.length ?
    JSON.stringify(config.partnerExemptPurposes) : '';
  row[39] = config.cardNamePartnerPurposes && config.cardNamePartnerPurposes.length ?
    JSON.stringify(config.cardNamePartnerPurposes) : '';
  row[40] = config.cashbackMerchants && config.cashbackMerchants.length ?
    JSON.stringify(config.cashbackMerchants) : '';
  // AP列：相手税区分の転記先列（任意）。未設定なら税区分を一切書かない。
  row[41] = Number.isInteger(config.columns.G) ? config.columns.G : '';
  row[42] = config.columns.L === undefined || config.columns.L === null ? '' : config.columns.L;
  // AR・AS列：相手科目コードの転記先列と、転記シートの科目一覧の範囲。
  // 未指定なら空（C を書かない顧客）である。
  row[43] = config.columns.C === undefined || config.columns.C === null ? '' : config.columns.C;
  row[44] = config.accountListRange === undefined || config.accountListRange === null ?
    '' : String(config.accountListRange);

  var masterSheet = requireSheet_(masterSpreadsheet_(), CONFIG.SHEET_NAMES.CUSTOMER_MASTER);
  ensureSheetWidth_(masterSheet, CUSTOMER_MASTER_COLUMNS_);
  var existing = findRowsByColumnValue_(masterSheet, 1, config.customerId, CUSTOMER_MASTER_COLUMNS_);
  if (config.columns.L === undefined && existing.length) row[42] = existing[0].values[42] || '';
  if (config.columns.C === undefined && existing.length) row[43] = existing[0].values[43] || '';
  if (config.accountListRange === undefined && existing.length) row[44] = existing[0].values[44] || '';
  var rowNumber = existing.length ? existing[0].rowNumber : masterSheet.getLastRow() + 1;
  ensureRowExists_(masterSheet, rowNumber);
  masterSheet.getRange(rowNumber, 1, 1, CUSTOMER_MASTER_COLUMNS_).setValues([row]);

  // 登録値そのものが4.3の検証を通ることを確認する（通らない行を残さない）。
  var registered = getCustomerById(String(config.customerId));
  var result = {
    updated: existing.length > 0,
    rowNumber: rowNumber,
    headerExpectation: JSON.parse(row[30]),
    rowScanLastColumn: rowScanLastColumn,
    customerId: registered.customerId
  };
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * カード形式マスターへ形式定義を1行投入する（2.1.2.1 初期投入の経路）。
 *
 * (形式ID, バージョン)で冪等 ── 既にあれば書かない。書く前に4.11の
 * スキーマ検証を通し、不正な定義を投入できないようにする。
 *
 * **AC列（有効化ゲート結果）は空欄のまま投入される。** 初期投入形式の
 * ゲートは10.4（初期サンプル登録後）で実行して埋める。それまでの間は
 * 形式の改訂（4.12.6）に乗せないこと。
 */
function installCardFormat(spec) {
  if (!spec || !spec.formatId) throw new TypeError('installCardFormat requires a formatId');
  var sheet = requireSheet_(masterSpreadsheet_(), CONFIG.SHEET_NAMES.CARD_FORMAT_MASTER);
  var now = nowIso_();
  var version = Number(spec.version || 1);

  if (spec.supersede === true) {
    // 仕様18.5：旧行は`有効=FALSE`で残し、新バージョン行を追加する。
    var allVersions = loadFormatDefinitions({formatId: spec.formatId});
    version = allVersions.reduce(function(max, row) {
      return Math.max(max, Number(row.version) || 0);
    }, 0) + 1;
    allVersions.filter(function(row) { return row.enabled; }).forEach(function(row) {
      sheet.getRange(row._rowNumber, 4).setValue(false);          // D 有効
      sheet.getRange(row._rowNumber, 23).setValue(now);           // W 無効化日時
      sheet.getRange(row._rowNumber, 24).setValue('SUPERSEDED');  // X 理由
      sheet.getRange(row._rowNumber, 34).setValue(now);           // AH 最終更新
    });
  } else {
    var existing = loadFormatDefinitions({formatId: spec.formatId, version: version});
    if (existing.length) {
      return {installed: false, reason: 'ALREADY_EXISTS', formatId: spec.formatId, version: version};
    }
  }
  var row = cardFormatRowValues_(spec, version, now, activeUserEmail_());

  var validated = formatRowFromValues_(row, null);
  if (!validated.valid) {
    throw new FormatDefinitionError('The definition does not pass the 2.1.2 schemas: ' +
      validated.problems.join('; '));
  }
  var rowNumber = sheet.getLastRow() + 1;
  ensureRowExists_(sheet, rowNumber);
  sheet.getRange(rowNumber, 1, 1, CARD_FORMAT_COLUMNS_).setValues([row]);
  return {installed: true, formatId: String(spec.formatId), version: version, rowNumber: rowNumber};
}

/** 登録と試し読みで同じセル値を作る。 */
function cardFormatRowValues_(spec, version, now, actor) {
  var row = Array(CARD_FORMAT_COLUMNS_).fill('');
  row[0] = String(spec.formatId);
  row[1] = String(spec.formatName || spec.formatId);
  row[2] = spec.status || 'active';
  row[3] = spec.enabled === undefined ? true : Boolean(spec.enabled);
  row[4] = JSON.stringify(spec.fileTypes || ['csv']);
  row[5] = JSON.stringify(spec.keywordRule);
  row[6] = Number(spec.headerRow);
  row[7] = Number(spec.dataStartRow);
  row[8] = spec.dateColumn || '';
  row[9] = spec.merchantColumn || '';
  row[10] = spec.amountColumn || '';
  row[11] = spec.purposeColumn || '';
  row[12] = spec.dateAltColumn || '';
  row[13] = spec.columnProfile ? JSON.stringify(spec.columnProfile) : '';
  row[14] = spec.exclusionRule ? JSON.stringify(spec.exclusionRule) : '';
  row[15] = spec.countTotalRule ? JSON.stringify(spec.countTotalRule) : '';
  row[16] = spec.billingRule ? JSON.stringify(spec.billingRule) : '';
  row[17] = spec.parserKind || 'generic';
  row[18] = version;
  row[19] = actor;
  row[21] = now;
  row[24] = spec.lookbackMonths === undefined ? '' : spec.lookbackMonths;
  row[25] = spec.forwardMonths === undefined ? '' : spec.forwardMonths;
  row[27] = spec.answers ? JSON.stringify(spec.answers) : '';
  row[29] = spec.revisionReason || 'NEW';
  row[30] = spec.foreignCurrencyColumn || '';
  row[31] = spec.foreignAmountColumn || '';
  row[32] = spec.exchangeRateColumn || '';
  row[33] = now;
  row[34] = spec.cardNameRule ? JSON.stringify(spec.cardNameRule) : '';
  row[35] = spec.amountFallbackColumn || '';
  row[36] = spec.sectionBreakRule ? JSON.stringify(spec.sectionBreakRule) : '';

  return row;
}

/**
 * 三井住友系（家計簿ダウンロード形。氏名行＋日付/店名/金額…）のCSV変種を
 * 初期形式として投入する。samplesのLINEPAYカードCSVがこの形である。
 *
 * 判定は「1行目に氏名行（様）＋明細行の列構造（A日付・C金額）」による。
 * この系はカード名がファイルごとに違うため、内容キーワードだけに頼れない。
 */
function installSmbcCsvFormat() {
  return installCardFormat({
    formatId: 'smbc_family_csv',
    formatName: '三井住友系CSV（氏名行つき7列）',
    fileTypes: ['csv'],
    keywordRule: {allOf: [{maxRow: 1, keywords: ['様'], minMatch: 1}]},
    headerRow: 1,
    dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C', purposeColumn: 'G',
    // C(ご利用金額)が空欄の行はF(当月支払額)を見る。キャッシュバックの
    // 行はカード明細側の仕様でCが空になる。
    amountFallbackColumn: 'F',
    columnProfile: {minColumns: 7, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 2, type: 'number', required: true}
    ]},
    exclusionRule: {
      excludeRowRanges: [{from: 1, to: 1}],
      excludeWhenDateAndAmountEmpty: true,
      rules: [
        {id: 'smbc_deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'},
        {id: 'smbc_total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true}
      ]
    },
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_年/]?(0[1-9]|1[0-2])月?',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]},
    parserKind: 'generic',
    version: 1,
    revisionReason: 'NEW'
  });
}

/**
 * 三井住友系のxlsx変種（8列：G=備考・H=使用用途）を投入する。
 * VisaLINEPay・Amazonマスター・三井住友NL等のExcel版がこの形。
 *
 * 注意：dカード系（9列・用途はI列）もこの判定に一致し得る。dカード用の
 * 変種を登録する時点で判定衝突（AMBIGUOUS）となり人の選択に回る ──
 * それまでの間、dカードのxlsxを流すと用途が全行空欄＝区分1で顧客へ
 * 差し戻される（黙って誤読はしない）。
 */
function installSmbcXlsxFormat() {
  return installCardFormat({
    formatId: 'smbc_family_x8',
    formatName: '三井住友系Excel（氏名行つき8列）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1, keywords: ['様'], minMatch: 1}]},
    headerRow: 1,
    dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C', purposeColumn: 'H',
    // C(ご利用金額)が空欄の行はF(当月支払額)を見る。キャッシュバックの
    // 行はカード明細側の仕様でCが空になる。
    amountFallbackColumn: 'F',
    columnProfile: {minColumns: 8, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 2, type: 'number', required: true}
    ]},
    exclusionRule: {
      excludeRowRanges: [{from: 1, to: 1}],
      excludeWhenDateAndAmountEmpty: true,
      rules: [
        {id: 'smbc_deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'},
        {id: 'smbc_total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true},
        SMBC_MEMBER_RULE_
      ]
    },
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_年/]?(0[1-9]|1[0-2])月?',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]},
    parserKind: 'generic',
    version: 1,
    revisionReason: 'NEW'
  });
}

/**
 * 顧客追記済み明細（使用用途列つき）の形式群・第1弾。
 *
 * samplesの実ファイル構造から導出した初期投入データ（2.1.2.1と同じ位置づけ。
 * データであって設計ではない）。同一発行元の幅違い変種は
 * `columnProfile.maxColumns`（実装差戻し#27）で判別する。
 *
 * まだ含めない（理由つき）：イオン系・UCS・コメリ（日付が数値のYYYYMMDD/
 * YYMMDDで、5.1.0の列挙では数値＝Excelシリアルとなり誤読するため、解釈の
 * 設計追加が先）、dカード内訳明細（複数セクション）、コストコ／オリコ
 * （ヘッダーブロックが縦持ち）。
 *
 * 期待する判定結果は`test/phase6-real-samples.test.js`が実サンプルから
 * 生成した固定データで固定している。ここを触ったらそちらも見ること。
 */
/**
 * dカードの「ご入金」行を転記しない規則（ko-ch さんの決定、2026-10-03）。
 * 形式の一覧（下）と後付けの関数（`installDocomoDepositRules`）の両方が使うので、
 * 一覧より前に置く ── GAS はファイルの上から順に値を入れるので、後ろに置くと
 * 一覧の側では未定義になる。
 */
var DOCOMO_DEPOSIT_RULE_ = Object.freeze({id: 'deposit', target: 'cell', column: 'E',
  match: 'contains', value: 'ご入金'});
var DOCOMO_DEPOSIT_FORMAT_IDS_ = Object.freeze(['docomo_family', 'docomo_family_x11']);

/**
 * 三井住友系の家族カードの「会員の見出し行」を取引にしない規則（第3段）。
 * 明細の途中に、1行目と同じ形の行（A＝`氏名 様`、B＝番号、C＝カード名）が入る。
 *
 * **A列（日付の列）の`様`だけを見る。**行全体で見ると、店名に`様`を含み
 * 日付の読めない本物の取引を黙って落とす。Aに`様`があり日付として読めない
 * 行は、取引である見込みが無い（取引ならAは日付）。
 */
var SMBC_MEMBER_RULE_ = Object.freeze({id: 'member', target: 'cell', column: 'A',
  match: 'contains', value: '様', onlyWhenDateEmpty: true});
var SMBC_MEMBER_FORMAT_IDS_ = Object.freeze(
  ['smbc_family_x6', 'smbc_family_x7', 'smbc_family_x8', 'smbc_family_x9']);

var ANNOTATED_FORMAT_SPECS_ = [
  {
    // 三井住友系の6列（用途の列なし）。1行目は氏名行で見出しの行が無い
    // 「仕入れ専用」のファイルがこの形。用途の列を1つ足した予備の形は
    // 判定の語が`様`だけなので作られない（`spec_purchase_only.md` §2.3）。
    formatId: 'smbc_family_x6', formatName: '三井住友系Excel（6列・用途の列なし）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1, keywords: ['様'], minMatch: 1}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C',
    // C(ご利用金額)が空欄の行はF(当月支払額)を見る。キャッシュバックの
    // 行はカード明細側の仕様でCが空になる。
    amountFallbackColumn: 'F',
    columnProfile: {minColumns: 6, maxColumns: 6, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 2, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'},
              {id: 'total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true},
              SMBC_MEMBER_RULE_]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 3}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_年/]?(0[1-9]|1[0-2])月?',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'smbc_family_x7', formatName: '三井住友系Excel（7列・用途G）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1, keywords: ['様'], minMatch: 1}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C', purposeColumn: 'G',
    // C(ご利用金額)が空欄の行はF(当月支払額)を見る。キャッシュバックの
    // 行はカード明細側の仕様でCが空になる。
    amountFallbackColumn: 'F',
    columnProfile: {minColumns: 7, maxColumns: 7, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 2, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'},
              {id: 'total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true},
              SMBC_MEMBER_RULE_]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 3}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_年/]?(0[1-9]|1[0-2])月?',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'smbc_family_x9', formatName: '三井住友系Excel（9列・用途I）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1, keywords: ['様'], minMatch: 1}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C', purposeColumn: 'I',
    // C(ご利用金額)が空欄の行はF(当月支払額)を見る。キャッシュバックの
    // 行はカード明細側の仕様でCが空になる。
    amountFallbackColumn: 'F',
    columnProfile: {minColumns: 9, maxColumns: 9, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 2, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'},
              {id: 'total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true},
              SMBC_MEMBER_RULE_]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 3}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_年/]?(0[1-9]|1[0-2])月?',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'jcb_family', formatName: 'JCB系Excel（13列・用途M）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 6,
      keywords: ['ご利用者', 'カテゴリ', 'ご利用日', 'ご利用先など', '使用用途'], minMatch: 5}]},
    headerRow: 6, dataStartRow: 7,
    dateColumn: 'C', merchantColumn: 'D', amountColumn: 'E', purposeColumn: 'M',
    columnProfile: {minColumns: 13, maxColumns: 13, sampleRows: 5, columns: [
      {index: 2, type: 'date', required: true},
      {index: 3, type: 'text', required: true},
      {index: 4, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 6}], excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true}]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: {sources: [
      {id: 'hdr_pay', kind: 'scanRows', scanMaxRows: 6,
        pattern: '今回のお支払日\\s+(20\\d{2})-(0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'jal_family', formatName: 'JALカード系Excel（9列・日付シリアル・用途I）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['確定情報', 'お支払日', 'ご利用店名', 'ご利用日', '使用用途'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 3,
    dateColumn: 'D', merchantColumn: 'C', amountColumn: 'G', purposeColumn: 'I',
    columnProfile: {minColumns: 9, maxColumns: 9, sampleRows: 5, columns: [
      {index: 3, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 6, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 2}], excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'tax_total', target: 'row', match: 'contains', value: '消費税課税対象合計',
        onlyWhenDateEmpty: true}]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'amex_6', formatName: 'AMEX系Excel（6列・用途F）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['ご利用日', 'データ処理日', 'ご利用内容', '金額', '使用用途'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'D', purposeColumn: 'F',
    columnProfile: {minColumns: 6, maxColumns: 6, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 3, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'amex_6_alt', formatName: 'AMEX系Excel（6列・用途を海外通貨列Eに記入）',
    fileTypes: ['xlsx'],
    // amex_7と見出しは同一で、違うのは幅だけ（換算レート列まで6列）。
    // 顧客は見出しの無い右端が無いため「海外通貨利用金額」列へ用途を書く。
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['ご利用日', 'データ処理日', 'ご利用内容', '金額', '換算レート'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'D', purposeColumn: 'E',
    columnProfile: {minColumns: 6, maxColumns: 6, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 3, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'amex_7', formatName: 'AMEX系Excel（7列・用途G）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['ご利用日', 'データ処理日', 'ご利用内容', '金額', '換算レート'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'D', purposeColumn: 'G',
    columnProfile: {minColumns: 7, maxColumns: 7, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 3, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'amex_9', formatName: 'AMEX系Excel（9列・会員番号つき・用途I）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['ご利用日', 'ご利用内容', 'カード会員様名', '会員番号', '金額'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'F', purposeColumn: 'I',
    columnProfile: {minColumns: 9, maxColumns: 9, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 5, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'rakuten_x11', formatName: '楽天カード系Excel（11列・用途K）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['利用日', '利用店名・商品名', '利用金額', '新規サイン', '使用用途'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'E', purposeColumn: 'K',
    columnProfile: {minColumns: 11, maxColumns: 11, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 4, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'deposit', target: 'row', match: 'contains', value: 'ご入金', onlyWhenDateEmpty: true}]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: {sources: [
      {id: 'fn_enavi', kind: 'fileName', pattern: 'enavi(20\\d{2})(0[1-9]|1[0-2])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'rakuten_x12', formatName: '楽天カード系Excel（12列・支払月・用途L）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['利用日', '利用店名・商品名', '利用金額', '支払月'], minMatch: 4}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'E', purposeColumn: 'L',
    columnProfile: {minColumns: 12, maxColumns: 12, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 4, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'deposit', target: 'row', match: 'contains', value: 'ご入金', onlyWhenDateEmpty: true}]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'saison_x8', formatName: 'セゾン系Excel（8列・用途H）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [
      {maxRow: 5, keywords: ['利用日', 'ご利用店名及び商品名', '利用金額', '使用用途'], minMatch: 4},
      {maxRow: 5, keywords: ['カード名称'], minMatch: 1}
    ]},
    headerRow: 5, dataStartRow: 7,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'F', purposeColumn: 'H',
    // 日付を必須にしない：明細候補行のサンプリングは金額だけの【小計】
    // 【合計】行も拾うため（2.1.2.3の評価規則）、日付必須だと自ファイルで
    // 不成立になる。判別は列数8＋見出しキーワードが担う。
    columnProfile: {minColumns: 8, maxColumns: 8, sampleRows: 5, columns: [
      {index: 1, type: 'text', required: true},
      {index: 5, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 6}], excludeWhenDateAndAmountEmpty: true,
      rules: [
        {id: 'subtotal', target: 'row', match: 'contains', value: '小計', onlyWhenDateEmpty: true},
        {id: 'total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true},
        {id: 'deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'}
      ]},
    countTotalRule: {count: {source: 'none'},
      total: {source: 'labeledRow', labelColumn: 'B', valueColumn: 'F', label: '【合計】', tolerance: 0},
      totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 2}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: {sources: [
      {id: 'hdr_pay', kind: 'scanRows', scanMaxRows: 4,
        pattern: 'お支払日\\s+(20\\d{2})-(0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'paypay_family', formatName: 'PayPayカード系Excel（13列・用途M）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['利用日/キャンセル日', '利用店名・商品名', '決済方法', '支払区分', '利用金額'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'F', purposeColumn: 'M',
    columnProfile: {minColumns: 13, maxColumns: 13, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 5, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'aupay_family', formatName: 'au PAYカード系Excel（7列・用途G）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['ご利用者', '支払区分', '利用日', '利用店名', '利用金額'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'C', merchantColumn: 'D', amountColumn: 'E', purposeColumn: 'G',
    columnProfile: {minColumns: 7, maxColumns: 7, sampleRows: 5, columns: [
      {index: 2, type: 'date', required: true},
      {index: 3, type: 'text', required: true},
      {index: 4, type: 'number', required: true}
    ]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    billingRule: null
  },
  {
    formatId: 'ucs_family', formatName: 'UCS系Excel（11列・数値YYYYMMDD・用途K）',
    fileTypes: ['xlsx'],
    // 見出しのセルが1つ欠けた明細を読むため、5語中4語で通す。幅（11）と
    // 列の型（C日付・D文字・E数）が別の形式とは分かれる。
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['支払方法コード', '支払方法', '利用日', '加盟店名称', '利用金額'], minMatch: 4}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'C', merchantColumn: 'D', amountColumn: 'E', purposeColumn: 'K',
    columnProfile: {minColumns: 11, maxColumns: 11, sampleRows: 5, columns: [
      {index: 2, type: 'date', required: true},
      {index: 3, type: 'text', required: true},
      {index: 4, type: 'number', required: true}
    ]},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_]?(0[1-9]|1[0-2])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'komeri_family', formatName: 'コメリ系Excel（11列・数値YYYYMMDD・用途K）',
    fileTypes: ['xlsx'],
    keywordRule: {allOf: [{maxRow: 1,
      keywords: ['ご利用日', 'ご利用先など', 'ご利用金額', '今回のご請求額', '使用用途'], minMatch: 5}]},
    headerRow: 1, dataStartRow: 2,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'D', purposeColumn: 'K',
    columnProfile: {minColumns: 11, maxColumns: 11, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 3, type: 'number', required: true}
    ]},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      // 月は2桁の枝を先に置く。`0?[1-9]`を先に書くと"11"の先頭だけが
      // 食われて月=1になる（後ろに必須の文字が続かないので後戻りしない）。
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_](1[0-2]|0?[1-9])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'docomo_family', formatName: 'dカード内訳明細Excel（9列・用途I）',
    fileTypes: ['xlsx'],
    // 1行目は表題、2行目がヘッダー。1行目まで含めると他形式と衝突しない。
    keywordRule: {allOf: [{maxRow: 2,
      keywords: ['ご利用内訳明細', 'カード番号', 'ご利用年月日', '利用店名', '利用金額'],
      minMatch: 5}]},
    headerRow: 2, dataStartRow: 3,
    dateColumn: 'D', merchantColumn: 'E', amountColumn: 'F', purposeColumn: 'I',
    columnProfile: {minColumns: 9, maxColumns: 10, sampleRows: 5, columns: [
      {index: 3, type: 'date', required: true},
      {index: 4, type: 'text', required: true},
      {index: 5, type: 'number', required: true}
    ]},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 3, column: 3}]},
    // 明細のあとに列構成の違う「キャッシングご返済明細」が続く。
    sectionBreakRule: {patterns: ['キャッシングご返済明細']},
    // 合計行は全セルが空白1つ。空白だけのセルは空欄として扱われるので、
    // 日付・金額が空の行として自然に落ちる。
    // 利用店名が「ご入金（07／10）」の行はカード会社への支払いの入金で、
    // 転記しない（ko-ch さんの決定、2026-10-03。dカードでは返金と区別しなくてよい）。
    exclusionRule: {excludeRowRanges: [{from: 1, to: 2}],
      excludeWhenDateAndAmountEmpty: true, rules: [DOCOMO_DEPOSIT_RULE_]},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ymd', kind: 'fileName', pattern: '_(20\\d{2})(1[0-2]|0[1-9])[0-3]\\d',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'orico_family', formatName: 'オリコ系Excel（縦持ち見出し＋15列・用途O）',
    fileTypes: ['xlsx'],
    // 1〜8行目は「項目名・値」の縦持ちブロック、9行目が<利用明細>、
    // 10行目が明細のヘッダー。
    keywordRule: {allOf: [{maxRow: 10,
      keywords: ['ご契約番号', '<利用明細>', 'ご利用日', 'ご利用先など', '当月ご請求額'],
      minMatch: 5}]},
    headerRow: 10, dataStartRow: 11,
    dateColumn: 'A', merchantColumn: 'B', amountColumn: 'I', purposeColumn: 'O',
    columnProfile: {minColumns: 14, maxColumns: 15, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 1, type: 'text', required: true},
      {index: 8, type: 'any', required: true}
    ]},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 2, column: 2},
      {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 10}],
      excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_]?(1[0-2]|0[1-9])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'aeon_x8', formatName: 'イオン系Excel（8列・数値YYMMDD・用途H）',
    fileTypes: ['xlsx'],
    // 明細ブロックは8行目から始まる（1〜7行目は請求額・口座の見出し）。
    keywordRule: {allOf: [{maxRow: 8,
      keywords: ['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額'], minMatch: 5}]},
    headerRow: 8, dataStartRow: 9,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'G', purposeColumn: 'H',
    columnProfile: {minColumns: 8, maxColumns: 8, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 6, type: 'number', required: true}
    ]},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 2}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    // 末尾に列構成の違う「分割・ボーナス払い明細」が続く。見出しで打ち切る
    // （下に取引がある月は5.3 M11が取り残しとして知らせる）。
    sectionBreakRule: {patterns: ['分割・ボーナス払い明細']},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 8}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_]?(0[1-9]|1[0-2])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    formatId: 'aeon_x9', formatName: 'イオン系Excel（9列・数値YYMMDD・用途I）',
    fileTypes: ['xlsx'],
    // 見出しのセルが1つ欠けた明細を読むため、5語中4語で通す。幅（9）と
    // 列の型（A日付・C文字・G数）が別の形式とは分かれる。
    keywordRule: {allOf: [{maxRow: 8,
      keywords: ['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額'], minMatch: 4}]},
    headerRow: 8, dataStartRow: 9,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'G', purposeColumn: 'I',
    columnProfile: {minColumns: 9, maxColumns: 9, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 6, type: 'number', required: true}
    ]},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 2}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    // 末尾に列構成の違う「分割・ボーナス払い明細」が続く。見出しで打ち切る
    // （下に取引がある月は5.3 M11が取り残しとして知らせる）。
    sectionBreakRule: {patterns: ['分割・ボーナス払い明細']},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 8}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_]?(0[1-9]|1[0-2])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  },
  {
    // イオン系の10列。9列（aeon_x9）と同じ並びで、用途の列だけが J に増える。
    formatId: 'aeon_x10', formatName: 'イオン系Excel（10列・数値YYMMDD・用途J）',
    fileTypes: ['xlsx'],
    // 見出しのセルが1つ欠けた明細を読むため、5語中4語で通す。幅（10）と
    // 列の型（A日付・C文字・G数）が別の形式とは分かれる。
    keywordRule: {allOf: [{maxRow: 8,
      keywords: ['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額'], minMatch: 4}]},
    headerRow: 8, dataStartRow: 9,
    dateColumn: 'A', merchantColumn: 'C', amountColumn: 'G', purposeColumn: 'J',
    columnProfile: {minColumns: 10, maxColumns: 10, sampleRows: 5, columns: [
      {index: 0, type: 'date', required: true},
      {index: 2, type: 'text', required: true},
      {index: 6, type: 'number', required: true}
    ]},
    cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 2}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
    // 末尾に列構成の違う「分割・ボーナス払い明細」が続く。見出しで打ち切る
    // （下に取引がある月は5.3 M11が取り残しとして知らせる）。
    sectionBreakRule: {patterns: ['分割・ボーナス払い明細']},
    exclusionRule: {excludeRowRanges: [{from: 1, to: 8}], excludeWhenDateAndAmountEmpty: true, rules: []},
    countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
    billingRule: {sources: [
      {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_]?(0[1-9]|1[0-2])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
    ]}
  }
];

/** 既存形式へカード名の取得元（AI列）を後付けする。 */
var CARD_NAME_RULE_PATCHES_ = Object.freeze({
  smbc_family_csv: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 3}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
  smbc_family_x8: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 3}, {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]}
});

/**
 * 第1弾の形式群を一括投入する。冪等 ── 既にある(形式ID, 版)は書かない。
 * あわせて`smbc_family_x8`へ列数上限（maxColumns=8）が無ければ、
 * 上限つきの新バージョンで置き換える（旧版は`有効=FALSE`で残る）。
 */
function installAnnotatedFormatsBatch1() {
  var results = ANNOTATED_FORMAT_SPECS_.map(function(spec) {
    return installCardFormat(Object.assign({parserKind: 'generic', version: 1,
      revisionReason: 'NEW'}, spec));
  });

  var x8 = loadFormatDefinitions({formatId: 'smbc_family_x8', enabled: true})[0];
  if (x8 && x8.valid && (!x8.columnProfile || x8.columnProfile.maxColumns === undefined)) {
    var upgraded = Object.assign({}, {
      formatId: 'smbc_family_x8', formatName: x8.formatName,
      fileTypes: x8.fileTypes, keywordRule: x8.keywordRule,
      headerRow: x8.headerRow, dataStartRow: x8.dataStartRow,
      dateColumn: x8.dateColumn, merchantColumn: x8.merchantColumn,
      amountColumn: x8.amountColumn, purposeColumn: x8.purposeColumn,
      columnProfile: Object.assign({}, x8.columnProfile || {minColumns: 8}, {maxColumns: 8}),
      exclusionRule: x8.exclusionRule, countTotalRule: x8.countTotalRule,
      billingRule: x8.billingRule, parserKind: x8.parserKind,
      revisionReason: 'DEFECT_FIX', supersede: true
    });
    results.push(installCardFormat(upgraded));
  }
  Logger.log(JSON.stringify(results, null, 2));
  return results;
}

/**
 * 投入済みの形式の1項目だけを差し替える（旧版は`有効=FALSE`で履歴に残る）。
 *
 * 差し替えは現行定義を読んで組み直して書く。**組み直しの一覧に項目を
 * 足し忘れると、別の修正を当てた瞬間にその項目が黙って消える** ── 実際
 * `installCardNameRules`は予備金額列を持たないまま書かれており、実行すれば
 * それを消した。項目が増えるたびに複数の関数を直す作りは必ず破れるので、
 * 引き継ぎはここ1か所に集める。
 *
 * @param {string} field 差し替える項目名（形式定義のプロパティ名）
 * @param {!Object<string,*>} wanted 形式ID → その項目のあるべき値
 * @param {string} reason 改訂理由
 */
function patchFormatField_(field, wanted, reason) {
  var results = Object.keys(wanted).map(function(formatId) {
    var current = loadFormatDefinitions({formatId: formatId, enabled: true})[0];
    if (!current || !current.valid) {
      return {formatId: formatId, skipped: current ? 'INVALID_DEFINITION' : 'NOT_INSTALLED'};
    }
    // 内容が同じときだけ飛ばす。「項目があるか」で判定すると、誤った値が
    // 入った版を直せない（実機に`\s`を落とした版が入った）。
    if (JSON.stringify(current[field] || null) === JSON.stringify(wanted[formatId] || null)) {
      return {formatId: formatId, skipped: 'ALREADY_SET'};
    }
    var next = {
      formatId: formatId, formatName: current.formatName, fileTypes: current.fileTypes,
      keywordRule: current.keywordRule, headerRow: current.headerRow,
      dataStartRow: current.dataStartRow, dateColumn: current.dateColumn,
      merchantColumn: current.merchantColumn, amountColumn: current.amountColumn,
      purposeColumn: current.purposeColumn, dateAltColumn: current.dateAltColumn,
      columnProfile: current.columnProfile, exclusionRule: current.exclusionRule,
      countTotalRule: current.countTotalRule, billingRule: current.billingRule,
      cardNameRule: current.cardNameRule,
      amountFallbackColumn: current.amountFallbackColumn,
      sectionBreakRule: current.sectionBreakRule,
      parserKind: current.parserKind,
      // 次の項目も新しい版へ引き継ぐ。落とすと、画面で登録した形式の回答（AB列。
      // 改訂の初期値と登録の取り消しが使う）や海外利用の列が、後付けのたびに消える。
      answers: current.answers,
      foreignCurrencyColumn: current.foreignCurrencyColumn,
      foreignAmountColumn: current.foreignAmountColumn,
      exchangeRateColumn: current.exchangeRateColumn,
      lookbackMonths: current.lookbackMonths === null ? undefined : current.lookbackMonths,
      forwardMonths: current.forwardMonths === null ? undefined : current.forwardMonths,
      revisionReason: reason, supersede: true
    };
    next[field] = wanted[formatId];
    return installCardFormat(next);
  });
  Logger.log(JSON.stringify(results, null, 2));
  return results;
}

/** 形式定義群から、ある項目を持つものを 形式ID → 値 に集める。 */
function wantedFormatField_(field, extras) {
  var wanted = Object.create(null);
  ANNOTATED_FORMAT_SPECS_.forEach(function(spec) {
    if (spec[field]) wanted[spec.formatId] = spec[field];
  });
  Object.keys(extras || {}).forEach(function(formatId) {
    wanted[formatId] = extras[formatId];
  });
  return wanted;
}

/**
 * カード名の取得元（AI列）を後付けする。年会費のように**明細の店名に
 * カード会社が現れない**取引の取引先を、カード名から決めるために要る
 * （実装差戻し#31）。
 */
function installCardNameRules() {
  return patchFormatField_('cardNameRule',
    wantedFormatField_('cardNameRule', CARD_NAME_RULE_PATCHES_), 'ENHANCEMENT');
}

/**
 * 予備の金額列（AJ列）を後付けする。「ご利用金額」が空欄でも「当月支払額」に
 * 金額がある行（キャッシュバック等）を人手なしで通すために要る。
 */
function installAmountFallbackColumns() {
  return patchFormatField_('amountFallbackColumn',
    wantedFormatField_('amountFallbackColumn',
      {smbc_family_csv: 'F', smbc_family_x8: 'F'}), 'ENHANCEMENT');
}

/**
 * セクション見出しの規則（AK列）を後付けする。イオン系の末尾にある
 * 「分割・ボーナス払い明細」を取引行として読ませないために要る。
 */
function installSectionBreakRules() {
  return patchFormatField_('sectionBreakRule',
    wantedFormatField_('sectionBreakRule', null), 'DEFECT_FIX');
}

/**
 * 請求年月の規則（AQ列）を後付けで差し替える。規則の誤りはコードを直した
 * だけでは実機に届かない ── 投入済みの定義が正だからである。月の枝順を
 * 誤った版が実機に入り、`komericard_2025_11`の締め年月が2024-12と読まれて
 * 明細8件が範囲外になった（2026-09-06）。
 */
function installBillingRules() {
  return patchFormatField_('billingRule',
    wantedFormatField_('billingRule', null), 'DEFECT_FIX');
}

/**
 * dカードの「ご入金」行を転記しない規則を後付けする（2026-10-03）。
 *
 * 明細に「ご入金（07／10）」のような行があり（日付・用途が空、金額はマイナス）、
 * 用途の空欄でファイルごと要修正に落ちていた（本番で 3 本）。ko-ch さんの決定：
 * dカードでは、利用店名に「ご入金」とあればカード会社への支払いの入金なので
 * 転記しない。**他のカードへ一般化しない** ── カード会社からの返金なら転記が
 * 要り、majica はカードへのチャージが同じ形で現れる（場合によるので形式ごとに決める）。
 *
 * 規則は**本番に入っている今の定義に足す**（コードの定義で置き換えない）。
 * `docomo_family_x11` は画面から登録した形式でコードに定義が無く、9 列の形式も
 * 本番で後付けが重なっている。足し済みなら何もしない（`ALREADY_SET`）。
 */
function installDocomoDepositRules() {
  var wanted = Object.create(null);
  DOCOMO_DEPOSIT_FORMAT_IDS_.forEach(function(formatId) {
    var current = loadFormatDefinitions({formatId: formatId, enabled: true})[0];
    // 無い・壊れた形式は `patchFormatField_` が理由を付けて飛ばす。
    if (!current || !current.valid) { wanted[formatId] = null; return; }
    var rule = JSON.parse(JSON.stringify(current.exclusionRule || {}));
    rule.rules = Array.isArray(rule.rules) ? rule.rules : [];
    if (!rule.rules.some(function(entry) { return entry && entry.id === DOCOMO_DEPOSIT_RULE_.id; })) {
      // 利用店名の列は形式ごとに持つ（どちらも E だが、定義の値を正とする）。
      rule.rules.push(Object.assign({}, DOCOMO_DEPOSIT_RULE_,
        {column: current.merchantColumn || DOCOMO_DEPOSIT_RULE_.column}));
    }
    wanted[formatId] = rule;
  });
  return patchFormatField_('exclusionRule', wanted, 'ENHANCEMENT');
}

/** 第3段で足す新しい形式。この順に投入する。 */
var PHASE3_NEW_FORMAT_IDS_ = Object.freeze(['aeon_x10', 'smbc_family_x6']);

/** 判定の語を「5 語中 4 語」にゆるめる形式と、その 5 語（本番の定義がこの 5 語のときだけ直す）。 */
var RELAXED_KEYWORD_FORMATS_ = Object.freeze({
  ucs_family: Object.freeze(['支払方法コード', '支払方法', '利用日', '加盟店名称', '利用金額']),
  aeon_x9: Object.freeze(['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額']),
  aeon_x10: Object.freeze(['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額'])
});
var RELAXED_KEYWORD_FROM_ = 5;
var RELAXED_KEYWORD_TO_ = 4;

/**
 * 第3段の形式と規則をカード形式マスターへ入れる。既定は見るだけ（何も書かない）。
 *
 * **同じ形式IDを二重に入れない。**有効・無効を問わず1行でもあれば
 * `ALREADY_EXISTS` にする ── 画面で無効にした形式を勝手に戻さない。
 * 規則 `member` は**本番に入っている今の定義に足す**（コードの定義で
 * 置き換えない）。`installDocomoDepositRules` と同じ考えで、画面から
 * 登録した形式や後付けの重なった定義を壊さない。
 *
 * @param {boolean=} apply true のときだけ書く
 * @return {{apply:boolean, formats:!Array<!Object>, memberRule:!Array<!Object>}}
 */
function installPhase3Formats(apply) {
  loadSettingsFromProperties();
  var doApply = apply === true;
  var result = {apply: doApply, formats: [], memberRule: []};

  PHASE3_NEW_FORMAT_IDS_.forEach(function(formatId) {
    var spec = ANNOTATED_FORMAT_SPECS_.filter(function(entry) {
      return entry.formatId === formatId;
    })[0];
    // 有効・無効を問わず全部の版を見る。
    if (loadFormatDefinitions({formatId: formatId}).length) {
      result.formats.push({formatId: formatId, action: 'ALREADY_EXISTS'});
      return;
    }
    if (!doApply) {
      result.formats.push({formatId: formatId, action: 'WOULD_INSTALL'});
      return;
    }
    var installed = installCardFormat(Object.assign(
      {parserKind: 'generic', version: 1, revisionReason: 'NEW'}, spec));
    result.formats.push({formatId: formatId, action: 'INSTALLED',
      version: installed.version, rowNumber: installed.rowNumber});
  });
  // 手順3は手順2の書込の直後に読む。取込のあいだだけ覚える一覧が
  // 残っていれば、入れたばかりの形式を見落とす。
  if (doApply) forgetFormatDefinitions_();

  var wanted = Object.create(null);
  SMBC_MEMBER_FORMAT_IDS_.forEach(function(formatId) {
    var current = loadFormatDefinitions({formatId: formatId, enabled: true})[0];
    if (!current) {
      result.memberRule.push({formatId: formatId, action: 'NOT_INSTALLED'});
      return;
    }
    if (current.valid !== true) {
      result.memberRule.push({formatId: formatId, action: 'INVALID_DEFINITION'});
      return;
    }
    var currentRules = current.exclusionRule && Array.isArray(current.exclusionRule.rules) ?
      current.exclusionRule.rules : [];
    if (currentRules.some(function(entry) {
      return entry && entry.id === SMBC_MEMBER_RULE_.id;
    })) {
      result.memberRule.push({formatId: formatId, action: 'ALREADY_SET'});
      return;
    }
    // 今の定義を深く写し、末尾に member を足したものを「あるべき値」にする。
    var rule = JSON.parse(JSON.stringify(current.exclusionRule || {}));
    rule.rules = Array.isArray(rule.rules) ? rule.rules : [];
    rule.rules.push(Object.assign({}, SMBC_MEMBER_RULE_));
    if (!doApply) {
      result.memberRule.push({formatId: formatId, action: 'WOULD_ADD'});
      return;
    }
    wanted[formatId] = rule;
    result.memberRule.push({formatId: formatId, action: 'ADDED'});
  });

  if (doApply && Object.keys(wanted).length) {
    var patched = patchFormatField_('exclusionRule', wanted, 'ENHANCEMENT');
    patched.forEach(function(entry) {
      var slot = result.memberRule.filter(function(item) {
        return item.formatId === entry.formatId;
      })[0];
      if (!slot) return;
      if (entry.skipped) {
        slot.action = entry.skipped;
        return;
      }
      slot.version = entry.version;
    });
    forgetFormatDefinitions_();
  }

  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * 本番の判定キーワードが「見込みどおりの形」なら、その条件（allOf[0]）を返す。違えば null。
 * 見込みどおり＝allOf がちょうど 1 条件・anyOf が無い（undefined・null・空の配列）・
 * 語が expectedWords と同じ集まり（数も同じ・重なりなし）・maxRow と minMatch が整数。
 * @param {*} keywordRule
 * @param {!Array<string>} expectedWords
 * @return {?Object}
 */
function relaxedKeywordCondition_(keywordRule, expectedWords) {
  if (!keywordRule || typeof keywordRule !== 'object') return null;
  if (!Array.isArray(keywordRule.allOf) || keywordRule.allOf.length !== 1) return null;
  var anyOf = keywordRule.anyOf;
  if (anyOf !== undefined && anyOf !== null &&
      !(Array.isArray(anyOf) && anyOf.length === 0)) return null;
  var condition = keywordRule.allOf[0];
  if (!condition || typeof condition !== 'object') return null;
  if (!Array.isArray(condition.keywords)) return null;
  if (!Number.isInteger(condition.maxRow)) return null;
  if (!Number.isInteger(condition.minMatch)) return null;
  if (!Array.isArray(expectedWords)) return null;
  var actualWords = condition.keywords.map(function(word) {
    return normalizeMerchant(String(word));
  }).sort();
  var wantedWords = expectedWords.map(function(word) {
    return normalizeMerchant(String(word));
  }).sort();
  if (JSON.stringify(actualWords) !== JSON.stringify(wantedWords)) return null;
  return condition;
}

/**
 * 判定の語を「5 語中 4 語」にゆるめた版をカード形式マスターへ入れる。既定は見るだけ（何も書かない）。
 * 本番の今の定義を写して minMatch だけを直す（コードの定義で置き換えない）。
 * @param {boolean=} apply true のときだけ書く
 * @return {{apply:boolean, formats:!Array<!Object>}}
 */
function installKeywordRelaxation(apply) {
  loadSettingsFromProperties();
  var doApply = apply === true;
  var result = {apply: doApply, formats: []};
  var wanted = Object.create(null);

  Object.keys(RELAXED_KEYWORD_FORMATS_).forEach(function(formatId) {
    var current = loadFormatDefinitions({formatId: formatId, enabled: true})[0];
    if (!current) {
      // 無効な版だけがあるときもここへ来る。無効な形式を戻さない。
      result.formats.push({formatId: formatId, action: 'NOT_INSTALLED'});
      return;
    }
    if (current.valid !== true) {
      result.formats.push({formatId: formatId, action: 'INVALID_DEFINITION'});
      return;
    }
    var condition = relaxedKeywordCondition_(current.keywordRule,
      RELAXED_KEYWORD_FORMATS_[formatId]);
    if (!condition) {
      // 画面や別の後付けで語が変わっていたら触らない。
      result.formats.push({formatId: formatId, action: 'UNEXPECTED_RULE'});
      return;
    }
    if (condition.minMatch === RELAXED_KEYWORD_TO_) {
      result.formats.push({formatId: formatId, action: 'ALREADY_SET'});
      return;
    }
    if (condition.minMatch !== RELAXED_KEYWORD_FROM_) {
      // 3 以下を 4 に上げることも、6 以上を下げることもしない。
      result.formats.push({formatId: formatId, action: 'UNEXPECTED_RULE',
        minMatch: condition.minMatch});
      return;
    }
    // 本番の定義を深く写し、minMatch だけを直したものを「あるべき値」にする。
    var next = JSON.parse(JSON.stringify(current.keywordRule));
    next.allOf[0].minMatch = RELAXED_KEYWORD_TO_;
    if (!doApply) {
      result.formats.push({formatId: formatId, action: 'WOULD_RELAX',
        version: current.version});
      return;
    }
    wanted[formatId] = next;
    result.formats.push({formatId: formatId, action: 'RELAXED'});
  });

  if (doApply && Object.keys(wanted).length) {
    var patched = patchFormatField_('keywordRule', wanted, 'ENHANCEMENT');
    patched.forEach(function(entry) {
      var slot = result.formats.filter(function(item) {
        return item.formatId === entry.formatId;
      })[0];
      if (!slot) return;
      if (entry.skipped) {
        slot.action = entry.skipped;
        return;
      }
      slot.version = entry.version;
    });
    forgetFormatDefinitions_();
  }

  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * 導入時の設定を Script Properties へまとめて保存する（10.4）。
 *
 * エディタから1回呼ぶための入口。**値の妥当性はここで検証しない** ──
 * 保存後に`validateSettings('ADMIN')`を実行し、その結果に従って直す。
 * 保存と検証を分けるのは、途中まで正しい設定を保存できるようにするため。
 */
function saveInstallationProperties(values) {
  if (!values || typeof values !== 'object') {
    throw new TypeError('saveInstallationProperties requires a settings object');
  }
  var properties = PropertiesService.getScriptProperties();
  var saved = [];
  Object.keys(values).forEach(function(key) {
    properties.setProperty(String(key), String(values[key]));
    saved.push(String(key));
  });
  return {saved: saved.sort()};
}
