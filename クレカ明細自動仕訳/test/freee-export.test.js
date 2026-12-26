'use strict';

/**
 * freee 取込用 Excel のサーバー側（仕様 `work/spec_freee_export.md` 版 1.0）。
 *
 * 値はすべて架空である。顧客 K9001・架空 太郎・テストカード。
 */
module.exports = ({test, assert, gas}) => {
  const zlib = require('node:zlib');
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const blank = (length) => Array(length).fill('');
  const call = (name, args = []) => {
    const result = gas.call(name, args);
    return result === undefined ? undefined : plain(result);
  };
  const caught = (fn) => {
    try {
      fn();
    } catch (error) {
      return error;
    }
    assert.fail('expected the call to throw');
  };

  const CUSTOMER_ID = 'K9001';
  const CUSTOMER_NAME = '架空 太郎';
  const TEMPLATE_ID = 'template';
  const DESTINATION_ID = 'destination';
  const DESTINATION_NAME = CUSTOMER_NAME + '_20261115-1000';
  const INPUT_SHEET = '入力用シート';
  const IMPORT_SHEET = '取込用';
  const HEADER_ROW = 4;
  const WORK_FOLDER = 'work-folder';
  const FILE_ID = 'fake-file-1';

  const HEADERS = [
    '日付', '伝票番号', '決算整理仕訳',
    '借方勘定科目', '借方科目コード', '借方補助科目', '借方取引先',
    '借方取引先コード', '借方部門', '借方品目', '借方メモタグ',
    '借方セグメント1', '借方セグメント2', '借方セグメント3',
    '借方金額', '借方税区分', '借方税額',
    '貸方勘定科目', '貸方科目コード', '貸方補助科目', '貸方取引先',
    '貸方取引先コード', '貸方部門', '貸方品目', '貸方メモタグ',
    '貸方セグメント1', '貸方セグメント2', '貸方セグメント3',
    '貸方金額', '貸方税区分', '貸方税額', '摘要'
  ];

  const TAX_10 = '課対仕入10%';
  const TAX_LIGHT = '課対仕入8%（軽）';

  function serial(iso) {
    const parts = String(iso).split('-').map(Number);
    return Math.round((Date.UTC(parts[0], parts[1] - 1, parts[2]) -
      Date.UTC(1899, 11, 30)) / 86400000);
  }

  function isEmpty(value) {
    if (value === undefined || value === null || value === '') return true;
    if (typeof value === 'number' && value === 0) return true;
    return typeof value === 'string' && value.trim() === '';
  }

  function normalizeRow(row, width) {
    const out = [];
    for (let index = 0; index < width; index += 1) {
      const value = row && row[index];
      out.push(value === undefined || value === null ? '' : value);
    }
    return out;
  }

  function inputHeader() {
    const header = blank(12);
    header[1] = '利用日';
    header[2] = '取引先';
    header[3] = '摘要';
    header[4] = 'メモ';
    header[5] = '支出金額';
    header[6] = '相手税区分';
    header[7] = '勘定科目';
    header[8] = '収入金額';
    header[9] = '内部取引ID';
    header[10] = 'freee取引先名';
    header[11] = '備考';
    return header;
  }

  function inputRow(spec) {
    const row = blank(12);
    row[1] = spec.date === undefined ? serial('2026-11-01') : spec.date;
    row[2] = '架空取引先';
    row[3] = spec.description === undefined ? '架空の摘要' : spec.description;
    row[4] = 'メモ';
    row[5] = spec.expense === undefined ? '' : spec.expense;
    row[6] = spec.tax === undefined ? '' : spec.tax;
    row[7] = '架空経費';
    row[8] = spec.income === undefined ? '' : spec.income;
    row[9] = spec.txId === undefined ? '' : spec.txId;
    row[10] = '架空店';
    row[11] = '';
    return row;
  }

  function importRow(spec) {
    const row = blank(32);
    row[0] = spec.date === undefined ? serial('2026-11-01') : spec.date;
    row[1] = spec.slip === undefined ? '1' : spec.slip;
    row[2] = spec.closing === undefined ? '' : spec.closing;
    row[3] = spec.debitAccount === undefined ? '架空経費' : spec.debitAccount;
    row[9] = spec.item === undefined ? '架空品目' : spec.item;
    row[10] = spec.memoTag === undefined ? '' : spec.memoTag;
    row[14] = spec.amount === undefined ? '' : spec.amount;
    row[15] = spec.debitTax === undefined ? '' : spec.debitTax;
    row[16] = spec.debitTaxAmount === undefined ? '' : spec.debitTaxAmount;
    row[17] = spec.creditAccount === undefined ? 'テストカード' : spec.creditAccount;
    row[28] = spec.amount === undefined ? '' : spec.amount;
    row[29] = spec.creditTax === undefined ? '' : spec.creditTax;
    row[30] = spec.creditTaxAmount === undefined ? '' : spec.creditTaxAmount;
    row[31] = spec.note === undefined ? '架空の摘要' : spec.note;
    return row;
  }

  function buildWorld(options = {}) {
    gas.stubs.reset();
    gas.stubs.createSpreadsheet('master', {sheets: [{name: '仮', values: [['x']]}]});
    gas.stubs.setActiveSpreadsheet('master');
    call('setMasterSpreadsheetId', ['master']);
    call('provisionMasterSheets');
    gas.stubs.setSpreadsheetOwner('master', 'owner@example.com');
    gas.stubs.setActiveUser('reviewer@example.com');
    gas.evaluate(
      "SETTINGS.TX_INDEX_SPREADSHEET_ID='txidx';" +
      "SETTINGS.SNAPSHOT_SPREADSHEET_ID='snap';" +
      "SETTINGS.EXECUTION_TIMEOUT_SECONDS=300;" +
      "SETTINGS.SAFETY_MARGIN_SECONDS=60;" +
      "SETTINGS.PARALLEL_WORK_FOLDER_ID='" + WORK_FOLDER + "';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='corpus';");
    gas.stubs.createSpreadsheet('txidx', {sheets: []});
    gas.stubs.createSpreadsheet('snap', {sheets: []});
    gas.stubs.createFolder('corpus', {fileIds: []});
    const work = gas.stubs.createFolder(WORK_FOLDER, {fileIds: []});
    gas.stubs.createFolder('dest-parent', {fileIds: [TEMPLATE_ID, DESTINATION_ID]});
    gas.stubs.createFolder('card-folder', {fileIds: []});
    gas.stubs.createFolder('root-folder', {subFolderIds: ['card-folder']});

    const inputSpecs = options.inputRows || [];
    const importSpecs = options.importRows || [];
    const inputValues = Array.from({length: HEADER_ROW + inputSpecs.length}, () => blank(12));
    inputValues[0][1] = options.cardName === undefined ? 'テストカード' : options.cardName;
    inputValues[HEADER_ROW - 1] = inputHeader();
    inputSpecs.forEach((spec, index) => {
      inputValues[HEADER_ROW + index] = inputRow(spec);
    });
    const importValues = [HEADERS.slice()];
    importSpecs.forEach((spec) => importValues.push(importRow(spec)));
    (options.extraImportRows || []).forEach((row) => importValues.push(row));

    const templateValues = Array.from({length: HEADER_ROW}, () => blank(12));
    templateValues[HEADER_ROW - 1] = inputHeader();
    gas.stubs.createSpreadsheet(TEMPLATE_ID, {
      name: CUSTOMER_NAME + '_雛形',
      sheets: [{name: INPUT_SHEET, values: templateValues, maxRows: 20, maxColumns: 12}]
    });
    gas.stubs.createSpreadsheet(DESTINATION_ID, {
      name: DESTINATION_NAME,
      sheets: [
        {name: INPUT_SHEET, values: inputValues, maxRows: 50, maxColumns: 12},
        {name: IMPORT_SHEET, values: importValues, maxRows: 50, maxColumns: 40}
      ]
    });
    call('registerTestCustomer', [{
      customerId: CUSTOMER_ID,
      customerName: CUSTOMER_NAME,
      active: true,
      sourceFolderId: 'root-folder',
      destinationSpreadsheetId: TEMPLATE_ID,
      destinationSheetName: INPUT_SHEET,
      columns: {B: 2, F: 3, I: 4, K: 11, M: 6, txId: 10, G: 7, L: 9},
      headerRow: HEADER_ROW,
      dataStartRow: HEADER_ROW + 1,
      rowScanLastColumn: 12,
      reviewers: 'reviewer@example.com',
      admins: 'owner@example.com'
    }]);
    (options.txs || []).forEach((spec) => seedTransaction(spec));
    return {
      work,
      destinationId: DESTINATION_ID,
      fileIds: options.fileIds || [FILE_ID],
      inputSpecs,
      importSpecs
    };
  }

  function seedTransaction(spec) {
    const row = gas.call('makeTransactionRow_', [{
      fullTxId: spec.txId,
      customerId: spec.customerId || CUSTOMER_ID,
      fileId: spec.fileId || FILE_ID,
      sourceRow: 1,
      originalAmount: spec.amount,
      originalMerchant: '架空店',
      planned: {m: spec.amount}
    }, 'RUN_TEST', '2026-11-15T00:00:00+09:00']);
    row[9] = spec.status || 'COMMITTED';
    gas.stubs.getSpreadsheet('master').getSheetByName('クレカ取引ログ').appendRow(row);
  }

  function simpleWorld(overrides = {}) {
    return buildWorld(Object.assign({
      inputRows: [{txId: 'TX-001', expense: 1000}],
      importRows: [{amount: 1000, debitTax: TAX_10, creditTax: '対象外'}],
      txs: [{txId: 'TX-001', amount: 1000}]
    }, overrides));
  }

  function createExport(world, options = {}) {
    return call('webAppCreateFreeeExport', [
      CUSTOMER_ID,
      world.destinationId,
      options.fileIds === undefined ? world.fileIds : options.fileIds,
      options.options === undefined ? {} : options.options
    ]);
  }

  function snapshotSpreadsheet(spreadsheetId) {
    const spreadsheet = gas.stubs.getSpreadsheet(spreadsheetId);
    const result = {};
    spreadsheet.getSheets().forEach((sheet) => {
      result[sheet.getName()] = plain(sheet.values);
    });
    return result;
  }

  function destinationSheet(world) {
    return gas.stubs.getSpreadsheet(world.destinationId).getSheetByName(INPUT_SHEET);
  }

  function importSheet(world) {
    return gas.stubs.getSpreadsheet(world.destinationId).getSheetByName(IMPORT_SHEET);
  }

  function exportedSheet(world) {
    const sheet = gas.stubs.getSpreadsheet(world.work.fileIds[world.work.fileIds.length - 1])
      .getSheetByName(IMPORT_SHEET);
    assert.ok(sheet, '一時ファイルに取込用シートが無い');
    return sheet;
  }

  function auditRows() {
    const sheet = gas.stubs.getSpreadsheet('master').getSheetByName('監査ログ');
    return sheet.getDataRange().getValues().slice(1)
      .filter((row) => String(row[2]) === 'FREEE_EXPORT');
  }

  function withDestinationReads(world, fn) {
    const real = gas.context.Sheets.Spreadsheets.Values.batchGet;
    const reads = [];
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      reads.push({spreadsheetId: String(spreadsheetId), request: request});
      return real.call(this, spreadsheetId, request);
    };
    try {
      return {
        result: fn(),
        reads: reads.filter((item) => item.spreadsheetId === String(world.destinationId))
      };
    } finally {
      gas.context.Sheets.Spreadsheets.Values.batchGet = real;
    }
  }

  function expectStop(result, code, stage) {
    assert.equal(result.ok, false, '止まるはずが通っている');
    assert.equal(result.created, false);
    assert.equal(result.code, code);
    if (stage) assert.equal(result.stage, stage);
    assert.ok(Array.isArray(result.stops) && result.stops.length, 'stops が空');
    assert.equal(result.stops[0].code, code);
  }

  function rowProblemsOf(result, kind) {
    return (result.rowProblems || []).filter((problem) => problem.kind === kind);
  }

  // ================= fx 1: 正常 =================
  test('fx 1: 正常な取込用から、作業用フォルダに 1 枚だけ作って読み返す', () => {
    const spec = {
      inputRows: [
        {txId: 'TX-101', expense: 1000, date: serial('2026-11-01')},
        {txId: 'TX-102', expense: 2000, date: serial('2026-11-02')},
        {txId: 'TX-103', income: 3000, date: serial('2026-11-03')}
      ],
      importRows: [
        {amount: 1000, date: serial('2026-11-01'), debitTax: TAX_10, creditTax: '対象外'},
        {amount: 2000, date: serial('2026-11-02'), debitTax: '', creditTax: '対象外'},
        {amount: 3000, date: serial('2026-11-03'), debitTax: '対象外', creditTax: TAX_10}
      ],
      txs: [
        {txId: 'TX-101', amount: 1000},
        {txId: 'TX-102', amount: 2000},
        {txId: 'TX-103', amount: -3000}
      ],
      extraImportRows: [blank(32), Array(32).fill(0)]
    };
    const world = buildWorld(spec);
    const before = snapshotSpreadsheet(world.destinationId);
    const result = createExport(world);

    assert.equal(result.ok, true);
    assert.equal(result.created, true);
    assert.equal(result.rows, 3);
    assert.equal(result.total, 6000);
    assert.equal(result.emptyTaxRows, 1, '税区分が空の行の数が違う');
    assert.equal(result.unbalancedAccepted, false);
    assert.equal(result.problemCount, 0);
    assert.equal(result.destinationSpreadsheetId, world.destinationId);
    assert.equal(world.work.fileIds.length, 1, '作業用フォルダに 1 つだけ作られていない');
    assert.equal(result.exportSpreadsheetId, world.work.fileIds[0]);
    assert.equal(result.fileName, DESTINATION_NAME + '_freee取込.xlsx');

    const exportFile = gas.stubs.getSpreadsheet(result.exportSpreadsheetId);
    assert.equal(exportFile.getName(), DESTINATION_NAME + '_freee取込');
    assert.equal(exportFile.getSheets().length, 1, 'シートが 1 枚でない');
    const sheet = exportFile.getSheetByName(IMPORT_SHEET);
    assert.ok(sheet, 'シート名が取込用でない');
    assert.equal(sheet.getMaxRows(), 4);
    assert.equal(sheet.getMaxColumns(), 32);

    const expectedRows = [HEADERS.slice()].concat(spec.importRows.map(importRow));
    const actualRows = sheet.values.slice(0, 4).map((row) => normalizeRow(row, 32));
    assert.deepEqual(actualRows, expectedRows, '見出しとデータ行の値・順が違う');

    const formats = sheet.getRange(2, 1, 3, 1).getNumberFormats()
      .map((row) => row[0]);
    assert.deepEqual(formats, ['yyyy/mm/dd', 'yyyy/mm/dd', 'yyyy/mm/dd'],
      'A2:A に日付の形式が無い');

    const requests = gas.stubs.getSheetsBatchUpdateRequests();
    assert.equal(requests.length, 1, '一時ファイルへの書込が 1 回でない');
    const batch = requests[0].requests;
    assert.ok(batch[0].updateSheetProperties, '最初が updateSheetProperties でない');
    assert.ok(batch[1].updateCells, '2 番目が updateCells でない');
    assert.ok(batch[2].repeatCell, '3 番目が repeatCell でない');
    assert.deepEqual(batch[2].repeatCell.range, {
      sheetId: batch[0].updateSheetProperties.properties.sheetId,
      startRowIndex: 1, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 1
    });
    assert.equal(batch[1].updateCells.fields, 'userEnteredValue');

    assert.equal(auditRows().length, 1, '監査が 1 件でない');
    const after = JSON.parse(String(auditRows()[0][10]));
    assert.equal(after.exportFileId, result.exportSpreadsheetId);
    assert.equal(after.rows, 3);
    assert.equal(after.total, 6000);
    assert.equal(after.emptyTaxRows, 1);
    assert.equal(after.unbalancedAccepted, false);
    assert.equal(after.problemCount, 0);

    assert.deepEqual(snapshotSpreadsheet(world.destinationId), before,
      '転記シートが変わっている（S2）');
  });

  // ================= fx 2: 文字列のまま =================
  test('fx 2: =1+1・2026/01/02・001・1/2 を、式・日付・数にしない', () => {
    const world = buildWorld({
      inputRows: [
        {txId: 'TX-201', expense: 100},
        {txId: 'TX-202', expense: 100},
        {txId: 'TX-203', expense: 100}
      ],
      importRows: [
        {amount: 100, note: '=1+1'},
        {amount: 100, note: '2026/01/02'},
        {amount: 100, note: '001', item: '1/2'}
      ],
      txs: [
        {txId: 'TX-201', amount: 100},
        {txId: 'TX-202', amount: 100},
        {txId: 'TX-203', amount: 100}
      ]
    });
    const result = createExport(world);
    assert.equal(result.ok, true);
    const sheet = exportedSheet(world);
    assert.equal(sheet.getRange(2, 32).getValue(), '=1+1');
    assert.equal(sheet.getRange(3, 32).getValue(), '2026/01/02');
    assert.equal(sheet.getRange(4, 32).getValue(), '001');
    assert.equal(sheet.getRange(4, 10).getValue(), '1/2');
    assert.equal(typeof sheet.getRange(2, 32).getValue(), 'string');
    assert.equal(typeof sheet.getRange(3, 32).getValue(), 'string');
    assert.equal(typeof sheet.getRange(4, 32).getValue(), 'string');
    assert.equal(sheet.getRange(2, 32).getFormula(), '', '式になっている');
  });

  // ================= fx 3: 0 と空白 =================
  test('fx 3: 文字の列の 0 と全角空白は空にし、0 だけ・空白だけの行は飛ばす', () => {
    const world = buildWorld({
      inputRows: [{txId: 'TX-301', expense: 1000}],
      importRows: [{amount: 1000, item: 0, memoTag: '　'}],
      extraImportRows: [Array(32).fill(0), Array(32).fill('　')],
      txs: [{txId: 'TX-301', amount: 1000}]
    });
    const result = createExport(world);
    assert.equal(result.ok, true);
    assert.equal(result.rows, 1, '空の行をデータ行として数えている');
    const sheet = exportedSheet(world);
    assert.equal(sheet.getMaxRows(), 2);
    assert.equal(sheet.getRange(2, 10).getValue(), '', '品目の 0 が空になっていない');
    assert.equal(sheet.getRange(2, 11).getValue(), '', 'メモタグの空白が空になっていない');
  });

  // ================= fx 4: 前提の止め =================
  test('fx 4: 前提が外れたら、読む前・作る前に止める', () => {
    // (a) 作業用フォルダが無い
    let world = buildWorld({inputRows: [], importRows: [], txs: []});
    gas.evaluate("SETTINGS.PARALLEL_WORK_FOLDER_ID='   ';");
    let before = gas.stubs.getSpreadsheetIds().slice().sort();
    let watched = withDestinationReads(world, () => createExport(world));
    expectStop(watched.result, 'WORK_FOLDER_MISSING', 'PRECONDITION');
    assert.equal(watched.reads.length, 0, '転記シートを読んでいる');
    assert.equal(gas.stubs.getDriveCreateCount(), 0);
    assert.equal(auditRows().length, 0, '監査を書いている');
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);

    // (b) 入金の列が無い顧客
    world = buildWorld({inputRows: [], importRows: [], txs: []});
    gas.stubs.getSpreadsheet('master').getSheetByName('顧客マスター').getRange(2, 43).setValue('');
    before = gas.stubs.getSpreadsheetIds().slice().sort();
    watched = withDestinationReads(world, () => createExport(world));
    expectStop(watched.result, 'TEMPLATE_UNSUPPORTED', 'PRECONDITION');
    assert.equal(watched.reads.length, 0);
    assert.equal(gas.stubs.getDriveCreateCount(), 0);
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);

    // (c) 取込用のタブが無い
    world = buildWorld({inputRows: [], importRows: [], txs: []});
    const destination = gas.stubs.getSpreadsheet(world.destinationId);
    destination.deleteSheet(destination.getSheetByName(IMPORT_SHEET));
    before = gas.stubs.getSpreadsheetIds().slice().sort();
    watched = withDestinationReads(world, () => createExport(world));
    expectStop(watched.result, 'IMPORT_SHEET_MISSING', 'PRECONDITION');
    assert.equal(watched.reads.length, 0);
    assert.equal(gas.stubs.getDriveCreateCount(), 0);
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);

    // (d) 見出しが違う
    world = simpleWorld();
    importSheet(world).getRange(1, 3).setValue('違う見出し');
    const snapshot = snapshotSpreadsheet(world.destinationId);
    watched = withDestinationReads(world, () => createExport(world));
    expectStop(watched.result, 'HEADER_MISMATCH', 'PRECONDITION');
    assert.equal(watched.reads.length, 1, '取込用を読んでいない');
    assert.equal(watched.reads[0].request.ranges.length, 3);
    const mismatch = watched.result.stops[0];
    assert.equal(mismatch.column, 'C');
    assert.equal(mismatch.expected, '決算整理仕訳');
    assert.equal(mismatch.actual, '違う見出し');
    assert.equal(gas.stubs.getDriveCreateCount(), 0);
    assert.equal(auditRows().length, 0);
    assert.deepEqual(snapshotSpreadsheet(world.destinationId), snapshot);
  });

  // ================= fx 5: B1 のカード名 =================
  test('fx 5: B1 が ○○カード・〇〇カード・空なら止め、テストカードは通す', () => {
    ['○○カード', '〇〇カード', ''].forEach((cardName) => {
      const world = simpleWorld({cardName: cardName});
      const result = createExport(world);
      expectStop(result, 'CARD_NAME_PLACEHOLDER', 'CONTENT');
      assert.equal(gas.stubs.getDriveCreateCount(), 0, '作ってしまっている');
    });
    const world = simpleWorld({cardName: 'テストカード'});
    const result = createExport(world);
    assert.equal(result.ok, true, '正しいカード名で止まっている');
  });

  // ================= fx 6: 行の問題 =================
  test('fx 6: 行の問題を種類ごとに、取込用の行・列で返す', () => {
    const world = simpleWorld();
    const good = {amount: 1000, debitTax: TAX_10, creditTax: '対象外'};
    let result;
    const sheet = importSheet(world);

    function resetGood(changes) {
      const row = importRow(Object.assign({}, good, changes || {}));
      sheet.getRange(2, 1, 1, 32).setValues([row]);
    }

    resetGood({debitAccount: '#N/A'});
    result = createExport(world);
    expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
    let problem = rowProblemsOf(result, 'FORMULA_ERROR')[0];
    assert.ok(problem, '数式のエラーを見逃している');
    assert.equal(problem.importRow, 2);
    assert.equal(problem.column, 'D');
    assert.equal(problem.value, '#N/A');

    [['2026/11/03', '文字列'], [46329.5, '小数'], [100, '範囲外']].forEach((pair) => {
      resetGood({date: pair[0]});
      result = createExport(world);
      expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
      problem = rowProblemsOf(result, 'DATE_INVALID')[0];
      assert.ok(problem, pair[1] + 'の日付を見逃している');
      assert.equal(problem.importRow, 2);
      assert.equal(problem.column, 'A');
      assert.equal(problem.value, null);
    });

    [0, 1.5, '1,200', 1e13].forEach((amount) => {
      resetGood({amount: amount});
      result = createExport(world);
      expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
      const problems = rowProblemsOf(result, 'AMOUNT_INVALID');
      assert.deepEqual(problems.map((item) => item.column).sort(), ['AC', 'O'],
        String(amount) + ' の金額を見逃している');
      assert.equal(problems[0].importRow, 2);
    });

    resetGood({});
    sheet.getRange(2, 15).setValue(100);
    sheet.getRange(2, 29).setValue(200);
    result = createExport(world);
    expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
    problem = rowProblemsOf(result, 'DEBIT_CREDIT_MISMATCH')[0];
    assert.ok(problem, '借方と貸方の違いを見逃している');
    assert.equal(problem.importRow, 2);

    resetGood({debitAccount: ''});
    result = createExport(world);
    expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
    problem = rowProblemsOf(result, 'ACCOUNT_EMPTY')[0];
    assert.equal(problem.column, 'D');

    resetGood({});
    sheet.getRange(2, 17).setValue('abc');
    result = createExport(world);
    expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
    problem = rowProblemsOf(result, 'TAX_AMOUNT_INVALID')[0];
    assert.equal(problem.column, 'Q');

    assert.equal(gas.stubs.getDriveCreateCount(), 0);
    assert.equal(auditRows().length, 0);
  });

  // ================= fx 7: 税区分の名前 =================
  test('fx 7: 税区分の 30 の名前を通し、一覧に無い名前は案内を付けて止める', () => {
    const cases = [
      {name: '対象外'}, {name: '対外仕入'}, {name: '対外売上'}, {name: '非課仕入'},
      {name: '非課売上'}, {name: TAX_10}, {name: TAX_LIGHT},
      {name: '非対仕入10%'}, {name: '非対仕入8%（軽）'},
      {name: '共対仕入10%'}, {name: '共対仕入8%（軽）'},
      {name: '課対仕返10%'}, {name: '課対仕返8%（軽）'},
      {name: '課税売上10%'}, {name: '課税売上8%（軽）'},
      {name: '課税売返10%'}, {name: '課税売返8%（軽）'},
      {name: '課対輸本'}, {name: '課対輸税10%'}, {name: '課対輸税8%（軽）'},
      {name: '地消貨割10%'}, {name: '地消貨割8%（軽）'},
      {name: '課対仕入（控80）10%', date: '2024-06-01'},
      {name: '課対仕入（控80）8%（軽）', date: '2024-06-01'},
      {name: '課対仕入（控70）10%', date: '2027-06-01'},
      {name: '課対仕入（控70）8%（軽）', date: '2027-06-01'},
      {name: '課対仕入（控50）10%', date: '2029-06-01'},
      {name: '課対仕入（控50）8%（軽）', date: '2029-06-01'},
      {name: '課対仕入（控30）10%', date: '2031-06-01'},
      {name: '課対仕入（控30）8%（軽）', date: '2031-06-01'}
    ];
    assert.equal(cases.length, 30, '前提：30 の名前');
    const world = buildWorld({
      inputRows: cases.map((item, index) => ({
        txId: 'TX-7-' + index, expense: 100, date: serial(item.date || '2026-11-01')
      })),
      importRows: cases.map((item) => ({
        amount: 100, date: serial(item.date || '2026-11-01'),
        debitTax: item.name, creditTax: '対象外'
      })),
      txs: cases.map((item, index) => ({txId: 'TX-7-' + index, amount: 100}))
    });
    const result = createExport(world);
    assert.equal(result.ok, true, '一覧の名前で止まっている');
    assert.equal(result.rows, 30);
    const sheet = exportedSheet(world);
    cases.forEach((item, index) => {
      assert.equal(sheet.getRange(index + 2, 16).getValue(), item.name,
        item.name + ' が変わっている');
    });

    const badWorld = simpleWorld();
    const badSheet = importSheet(badWorld);
    const bad = [
      {value: '不課税', hint: {code: 'ALIAS', suggestion: '対象外'}},
      {value: '課対売上10%', hint: {code: 'ALIAS', suggestion: '課税売上10%'}},
      {value: '課対仕入', hint: {code: 'RATE_MISSING',
        suggestions: [TAX_10, TAX_LIGHT]}},
      {value: '課対仕入(控80)10%', hint: {code: 'WIDTH',
        suggestion: '課対仕入（控80）10%'}},
      {value: ' ' + TAX_10, hint: {code: 'SPACE', suggestion: TAX_10}},
      {value: '課対仕入8%', hint: null},
      {value: 10, hint: null}
    ];
    bad.forEach((item) => {
      const row = importRow({amount: 1000, debitTax: item.value, creditTax: ''});
      badSheet.getRange(2, 1, 1, 32).setValues([row]);
      const stopped = createExport(badWorld);
      expectStop(stopped, 'ROW_PROBLEMS', 'CONTENT');
      const unknown = rowProblemsOf(stopped, 'TAX_NAME_UNKNOWN')
        .filter((problem) => problem.column === 'P')[0];
      assert.ok(unknown, String(item.value) + ' を止めていない');
      assert.deepEqual(unknown.hint, item.hint, String(item.value) + ' の案内が違う');
    });
  });

  // ================= fx 8: 税区分が空 =================
  test('fx 8: 税区分が空の行は通す（freee が勘定科目の税区分を使う）', () => {
    const world = buildWorld({
      inputRows: [{txId: 'TX-801', expense: 1000}],
      importRows: [{amount: 1000, debitTax: '', creditTax: ''}],
      txs: [{txId: 'TX-801', amount: 1000}]
    });
    const result = createExport(world);
    assert.equal(result.ok, true, '空の税区分を止めている（S7）');
    assert.equal(result.emptyTaxRows, 1);
  });

  // ================= fx 9: 期間の境目 =================
  test('fx 9: 控xx の期間の両端を含み、外は止める', () => {
    const world = simpleWorld();
    const sheet = importSheet(world);
    const input = destinationSheet(world);
    const boundaries = [
      {tax: '課対仕入（控80）10%', value: 45199, ok: false},
      {tax: '課対仕入（控80）10%', value: 45200, ok: true},
      {tax: '課対仕入（控80）10%', value: 46295, ok: true},
      {tax: '課対仕入（控80）10%', value: 46296, ok: false},
      {tax: '課対仕入（控70）10%', value: 46295, ok: false},
      {tax: '課対仕入（控70）10%', value: 46296, ok: true},
      {tax: '課対仕入（控70）10%', value: 47026, ok: true},
      {tax: '課対仕入（控70）10%', value: 47027, ok: false},
      {tax: '課対仕入（控50）10%', value: 47027, ok: true},
      {tax: '課対仕入（控50）10%', value: 47756, ok: true},
      {tax: '課対仕入（控50）10%', value: 47757, ok: false},
      {tax: '課対仕入（控30）10%', value: 47757, ok: true},
      {tax: '課対仕入（控30）10%', value: 48121, ok: true},
      {tax: '課対仕入（控30）10%', value: 48122, ok: false}
    ];
    boundaries.forEach((boundary) => {
      input.getRange(5, 2).setValue(boundary.value);
      sheet.getRange(2, 1).setValue(boundary.value);
      sheet.getRange(2, 16).setValue(boundary.tax);
      sheet.getRange(2, 30).setValue('対象外');
      const result = createExport(world);
      if (boundary.ok) {
        assert.equal(result.ok, true, boundary.value + ' で止まっている');
      } else {
        expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
        const problem = rowProblemsOf(result, 'TAX_DATE_MISMATCH')[0];
        assert.ok(problem, boundary.value + ' の期間外を見逃している');
        assert.equal(problem.column, 'P');
      }
    });
  });

  // ================= fx 10: 行数の不一致 =================
  test('fx 10: 入力用の行と取込用の行の数が合わなければ止める', () => {
    const world = buildWorld({
      inputRows: [
        {txId: 'TX-1001', expense: 1000},
        {txId: 'TX-1002', expense: 2000}
      ],
      importRows: [{amount: 1000}],
      txs: [
        {txId: 'TX-1001', amount: 1000},
        {txId: 'TX-1002', amount: 2000}
      ]
    });
    const result = createExport(world);
    expectStop(result, 'ROW_COUNT_MISMATCH', 'CONTENT');
    const stop = result.stops.filter((item) => item.code === 'ROW_COUNT_MISMATCH')[0];
    assert.ok(stop, '行数の不一致が無い');
    assert.equal(stop.inputRows, 2);
    assert.equal(stop.importRows, 1);
    assert.equal(gas.stubs.getDriveCreateCount(), 0);
  });

  // ================= fx 11: 合計の不一致 =================
  test('fx 11: 行の数が同じでも、金額の合計が違えば止める', () => {
    const world = buildWorld({
      inputRows: [{txId: 'TX-1101', expense: 1000}],
      importRows: [{amount: 900}],
      txs: [{txId: 'TX-1101', amount: 1000}]
    });
    const result = createExport(world);
    expectStop(result, 'AMOUNT_TOTAL_MISMATCH', 'CONTENT');
    const stop = result.stops.filter((item) => item.code === 'AMOUNT_TOTAL_MISMATCH')[0];
    assert.ok(stop, '合計の不一致が無い');
    assert.equal(stop.inputTotal, 1000);
    assert.equal(stop.importTotal, 900);
  });

  // ================= fx 12: 入力の金額が読めない =================
  test('fx 12: 入力用の金額が数として読めなければ、行と列を返す', () => {
    const world = buildWorld({
      inputRows: [{txId: 'TX-1201', expense: 'abc'}],
      importRows: [{amount: 1000}],
      txs: [{txId: 'TX-1201', amount: 1000}]
    });
    const result = createExport(world);
    expectStop(result, 'INPUT_AMOUNT_INVALID', 'CONTENT');
    const stop = result.stops.filter((item) => item.code === 'INPUT_AMOUNT_INVALID')[0];
    assert.ok(stop, '読めない入力金額が無い');
    assert.equal(stop.count, 1);
    assert.equal(stop.rows[0].inputRow, HEADER_ROW + 1);
    assert.equal(stop.rows[0].column, 'F', '入力用の金額列が違う');
  });

  // ================= fx 13: 取り込む行が無い =================
  test('fx 13: 取込用が全部空で入力用にも金額が無ければ止める', () => {
    const world = buildWorld({
      inputRows: [],
      importRows: [],
      extraImportRows: [blank(32), Array(32).fill('　')],
      txs: []
    });
    const result = createExport(world);
    expectStop(result, 'NO_DATA_ROWS', 'CONTENT');
    assert.equal(result.rowProblemCount, 0);
  });

  // ================= fx 14: 要確認 =================
  test('fx 14: 要確認が 1 行でも残っていれば作らず、COMMITTED なら作る', () => {
    const waiting = buildWorld({
      inputRows: [{txId: 'TX-1401', expense: 1000}],
      importRows: [{amount: 1000}],
      txs: [{txId: 'TX-1401', amount: 1000, status: 'REVIEW_REQUIRED'}]
    });
    const stopped = createExport(waiting);
    expectStop(stopped, 'REVIEW_REMAINING', 'CONTENT');
    const stop = stopped.stops.filter((item) => item.code === 'REVIEW_REMAINING')[0];
    assert.equal(stop.count, 1);
    assert.deepEqual(stop.rowNumbers, [HEADER_ROW + 1]);
    assert.equal(gas.stubs.getDriveCreateCount(), 0, '要確認が残るのに作っている（S5）');

    const committed = buildWorld({
      inputRows: [{txId: 'TX-1402', expense: 1000}],
      importRows: [{amount: 1000}],
      txs: [{txId: 'TX-1402', amount: 1000, status: 'COMMITTED'}]
    });
    assert.equal(createExport(committed).ok, true, '確定済みなのに止まっている');
  });

  // ================= fx 15: 書き込み途中 =================
  test('fx 15: PREPARED・WRITING が残っていれば作らない', () => {
    ['PREPARED', 'WRITING'].forEach((status) => {
      const world = buildWorld({
        inputRows: [{txId: 'TX-1501', expense: 1000}],
        importRows: [{amount: 1000}],
        txs: [{txId: 'TX-1501', amount: 1000, status: status}]
      });
      const result = createExport(world);
      expectStop(result, 'WRITE_IN_PROGRESS', 'CONTENT');
      const stop = result.stops.filter((item) => item.code === 'WRITE_IN_PROGRESS')[0];
      assert.equal(stop.count, 1, status);
      assert.deepEqual(stop.rowNumbers, [HEADER_ROW + 1]);
      assert.equal(gas.stubs.getDriveCreateCount(), 0);
    });
  });

  // ================= fx 16: 別の顧客 =================
  test('fx 16: 別の顧客の取引は、不一致を承知しても作らない', () => {
    const world = buildWorld({
      inputRows: [{txId: 'TX-1601', expense: 1000}],
      importRows: [{amount: 1000}],
      txs: [{txId: 'TX-1601', amount: 1000, customerId: 'K9002'}]
    });
    const result = createExport(world, {options: {acceptUnbalanced: true}});
    expectStop(result, 'FOREIGN_CUSTOMER', 'CONTENT');
    const stop = result.stops.filter((item) => item.code === 'FOREIGN_CUSTOMER')[0];
    assert.equal(stop.count, 1);
    assert.deepEqual(stop.rowNumbers, [HEADER_ROW + 1]);
    assert.equal(gas.stubs.getDriveCreateCount(), 0, '別の顧客の取引で作っている（S5）');
  });

  // ================= fx 17: 不一致 =================
  test('fx 17: 不一致は acceptUnbalanced === true のときだけ作る', () => {
    const world = buildWorld({
      inputRows: [{txId: 'TX-1701', expense: 1000}],
      importRows: [{amount: 1000}],
      txs: [
        {txId: 'TX-1701', amount: 1000},
        {txId: 'TX-1702', amount: 500}
      ]
    });
    const stopped = createExport(world);
    expectStop(stopped, 'UNBALANCED', 'CONFIRM');
    const stop = stopped.stops[0];
    assert.equal(stop.problemCount, 1);
    assert.deepEqual(stop.problemKinds, {MISSING: 1});
    assert.equal(stop.residual, 500);
    assert.equal(gas.stubs.getDriveCreateCount(), 0);

    ['true', 1].forEach((value) => {
      const refused = createExport(world, {options: {acceptUnbalanced: value}});
      expectStop(refused, 'UNBALANCED', 'CONFIRM');
      assert.equal(gas.stubs.getDriveCreateCount(), 0, String(value) + ' で作っている（S6）');
    });

    const accepted = createExport(world, {options: {acceptUnbalanced: true}});
    assert.equal(accepted.ok, true, '承知しても作れない');
    assert.equal(accepted.unbalancedAccepted, true);
    assert.equal(auditRows().length, 1);
    const after = JSON.parse(String(auditRows()[0][10]));
    assert.equal(after.unbalancedAccepted, true);
    assert.equal(after.problemCount, 1);
  });

  // ================= fx 18: 止めをまとめて返す =================
  test('fx 18: 直す所が全部分かるよう、CONTENT の止めをまとめて返す', () => {
    const world = buildWorld({
      cardName: '○○カード',
      inputRows: [{txId: 'TX-1801', expense: 1000}],
      importRows: [{amount: 1000, debitTax: '不課税', creditTax: '対象外'}],
      txs: [{txId: 'TX-1801', amount: 1000, status: 'REVIEW_REQUIRED'}]
    });
    const result = createExport(world);
    expectStop(result, 'CARD_NAME_PLACEHOLDER', 'CONTENT');
    assert.deepEqual(result.stops.map((item) => item.code),
      ['CARD_NAME_PLACEHOLDER', 'ROW_PROBLEMS', 'REVIEW_REMAINING']);
  });

  // ================= fx 19: 行の問題は 30 件まで =================
  test('fx 19: rowProblems は 30 件までで、総数は別に返す', () => {
    const inputRows = [];
    const importRows = [];
    const txs = [];
    for (let index = 0; index < 35; index += 1) {
      inputRows.push({txId: 'TX-19-' + index, expense: 100});
      importRows.push({amount: 100, debitAccount: ''});
      txs.push({txId: 'TX-19-' + index, amount: 100});
    }
    const world = buildWorld({inputRows: inputRows, importRows: importRows, txs: txs});
    const result = createExport(world);
    expectStop(result, 'ROW_PROBLEMS', 'CONTENT');
    assert.equal(result.rowProblems.length, 30, '30 件に絞っていない');
    assert.equal(result.rowProblemCount, 35, '総数を返していない');
    assert.equal(result.stops[0].count, 35);
  });

  // ================= fx 20: 読み返しの食い違い =================
  test('fx 20: 読み返しが違えば作った一時ファイルを消して WRITE_VERIFY_FAILED', () => {
    const world = simpleWorld();
    const before = gas.stubs.getSpreadsheetIds().slice().sort();
    gas.stubs.setFreeeExportCorruptCell({row: 2, column: 4, value: '食い違い'});
    const result = createExport(world);
    expectStop(result, 'WRITE_VERIFY_FAILED', 'CONTENT');
    assert.equal(result.stops[0].row, 2);
    assert.equal(result.stops[0].column, 'D');
    assert.equal(gas.stubs.getDriveCreateCount(), 1);
    assert.equal(gas.stubs.getDriveRemovedIds().length, 1, '一時ファイルを消していない（S8）');
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before,
      '一時ファイルが残っている');
    assert.equal(auditRows().length, 0, '監査を書いている（S10）');
  });

  // ================= fx 21: 監査が投げる =================
  test('fx 21: 監査に失敗したら、一時ファイルを消して例外を投げる', () => {
    const world = simpleWorld();
    const before = gas.stubs.getSpreadsheetIds().slice().sort();
    const realAudit = gas.context.appendAudit;
    gas.context.appendAudit = function() { throw new Error('audit failed'); };
    try {
      const error = caught(() => gas.call('webAppCreateFreeeExport', [
        CUSTOMER_ID, world.destinationId, world.fileIds, {}
      ]));
      assert.match(String(error.message), /audit failed/);
    } finally {
      gas.context.appendAudit = realAudit;
    }
    assert.equal(gas.stubs.getDriveRemovedIds().length, 1, '一時ファイルを消していない（S10）');
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);
  });

  // ================= fx 22: 作った後の batchUpdate が投げる =================
  test('fx 22: 一時ファイルへの書込が投げたら、消して例外を投げる', () => {
    const world = simpleWorld();
    const before = gas.stubs.getSpreadsheetIds().slice().sort();
    const realBatchUpdate = gas.context.Sheets.Spreadsheets.batchUpdate;
    gas.context.Sheets.Spreadsheets.batchUpdate = function() { throw new Error('write failed'); };
    try {
      const error = caught(() => gas.call('webAppCreateFreeeExport', [
        CUSTOMER_ID, world.destinationId, world.fileIds, {}
      ]));
      assert.match(String(error.message), /write failed/);
    } finally {
      gas.context.Sheets.Spreadsheets.batchUpdate = realBatchUpdate;
    }
    assert.equal(gas.stubs.getDriveRemovedIds().length, 1, '一時ファイルを消していない（S8）');
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);
  });

  // ================= fx 23: 後片付け =================
  test('fx 23: 60 分以上前の freee 取込用スプレッドシートだけを消し、失敗しても作る', () => {
    const world = simpleWorld();
    const now = Date.now();
    const drive = gas.context.Drive.Files;
    const created = {};
    gas.stubs.setClock(now - 61 * 60000);
    created.oldExport = drive.create({name: 'old_export', mimeType: 'application/vnd.google-apps.spreadsheet',
      parents: [WORK_FOLDER], appProperties: {ccExportKind: 'FREEE_EXPORT'}}).id;
    created.oldNoProperties = drive.create({name: 'old_plain',
      mimeType: 'application/vnd.google-apps.spreadsheet', parents: [WORK_FOLDER]}).id;
    created.oldTmp = drive.create({name: 'tmp_import_x',
      mimeType: 'application/vnd.google-apps.spreadsheet', parents: [WORK_FOLDER]}).id;
    created.oldOtherKind = drive.create({name: 'old_other',
      mimeType: 'application/vnd.google-apps.spreadsheet', parents: [WORK_FOLDER],
      appProperties: {ccExportKind: 'OTHER'}}).id;
    gas.stubs.setClock(now - 59 * 60000);
    created.recentExport = drive.create({name: 'recent_export',
      mimeType: 'application/vnd.google-apps.spreadsheet', parents: [WORK_FOLDER],
      appProperties: {ccExportKind: 'FREEE_EXPORT'}}).id;
    gas.stubs.setClock(null);
    gas.stubs.createFile('old_not_spreadsheet', {
      name: 'old_not_spreadsheet', contentType: 'text/plain',
      createdTime: new Date(now - 61 * 60000),
      appProperties: {ccExportKind: 'FREEE_EXPORT'}
    });
    world.work.fileIds.push('old_not_spreadsheet');

    const result = createExport(world);
    assert.equal(result.ok, true);
    const removed = gas.stubs.getDriveRemovedIds();
    assert.deepEqual(removed, [created.oldExport], '消すものだけを消していない（S9）');
    assert.ok(gas.stubs.getSpreadsheetIds().indexOf(created.recentExport) >= 0);
    assert.ok(gas.stubs.getSpreadsheetIds().indexOf(created.oldNoProperties) >= 0);
    assert.ok(gas.stubs.getSpreadsheetIds().indexOf(created.oldTmp) >= 0);
    assert.ok(gas.stubs.getSpreadsheetIds().indexOf(created.oldOtherKind) >= 0);

    // 一覧が投げても作る
    gas.stubs.setDriveListFailures([500]);
    const listFailed = createExport(world);
    assert.equal(listFailed.ok, true, '一覧の失敗で作るのを止めている');

    // 削除が投げても作る
    gas.stubs.setDriveRemoveFailures([500]);
    const removeFailed = createExport(world);
    assert.equal(removeFailed.ok, true, '削除の失敗で作るのを止めている');
  });

  // ================= fx 24: 認可・転記先 =================
  test('fx 24: 認可と転記先の確かめが通らなければ、読まない・作らない', () => {
    let world = simpleWorld();
    let before = gas.stubs.getSpreadsheetIds().slice().sort();
    let watched = withDestinationReads(world, () => caught(() => gas.call(
      'webAppCreateFreeeExport', ['K9999', world.destinationId, world.fileIds, {}])));
    assert.ok(watched.result, '認可されない顧客で例外が出ていない');
    assert.equal(watched.reads.length, 0, '認可の前に転記シートを読んでいる（S11）');
    assert.equal(gas.stubs.getDriveCreateCount(), 0);

    world = simpleWorld();
    before = gas.stubs.getSpreadsheetIds().slice().sort();
    watched = withDestinationReads(world, () => caught(() => gas.call(
      'webAppCreateFreeeExport', [CUSTOMER_ID, TEMPLATE_ID, world.fileIds, {}])));
    assert.ok(watched.result, '雛形を転記先として受け付けている');
    assert.equal(watched.reads.length, 0);
    assert.equal(gas.stubs.getDriveCreateCount(), 0);
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);
  });

  // ================= fx 25: 読取の回数 =================
  test('fx 25: 成功のとき、転記シートの読取は 1 回・書込は 0 回', () => {
    const world = simpleWorld();
    const before = snapshotSpreadsheet(world.destinationId);
    const watched = withDestinationReads(world, () => createExport(world));
    assert.equal(watched.result.ok, true);
    assert.equal(watched.reads.length, 1, '転記シートを 2 回以上読んでいる（S2）');
    assert.equal(watched.reads[0].request.ranges.length, 3, '範囲が 3 つでない');
    assert.deepEqual(snapshotSpreadsheet(world.destinationId), before,
      '転記シートに書いている（S2）');
  });

  // ================= fx 26: 置き場 =================
  test('fx 26: 一時ファイルの親は作業用フォルダだけ', () => {
    const world = simpleWorld();
    const result = createExport(world);
    assert.equal(result.ok, true);
    const file = gas.context.DriveApp.getFileById(result.exportSpreadsheetId);
    const parents = [];
    const iterator = file.getParents();
    while (iterator.hasNext()) parents.push(String(iterator.next().getId()));
    assert.deepEqual(parents, [WORK_FOLDER], '作業用フォルダ以外にも置いている（S8）');

    const listing = gas.context.Drive.Files.list({q: "'" + WORK_FOLDER + "' in parents"});
    const listed = listing.files.filter((item) => item.id === result.exportSpreadsheetId)[0];
    assert.ok(listed, '作業用フォルダの一覧に出ていない');
    assert.deepEqual(listed.parents, [WORK_FOLDER]);
  });

  // ================= fx 27: 本体の acceptUnbalanced の厳しさ =================
  test('fx 27: 本体（46）も、acceptUnbalanced が真偽値の true のときだけ承知する', () => {
    const world = buildWorld({
      inputRows: [{txId: 'TX-2701', expense: 1000}],
      importRows: [{amount: 1000}],
      txs: [
        {txId: 'TX-2701', amount: 1000},
        {txId: 'TX-2702', amount: 500}
      ]
    });
    const base = call('getCustomerById', [CUSTOMER_ID]);
    const customer = Object.assign({}, base, {destinationSpreadsheetId: world.destinationId});
    ['true', 1, '1', {}, []].forEach((value) => {
      const refused = call('freeeExportCreate_',
        [customer, world.destinationId, world.fileIds, value]);
      expectStop(refused, 'UNBALANCED', 'CONFIRM');
      assert.equal(gas.stubs.getDriveCreateCount(), 0,
        JSON.stringify(value) + ' のような真偽値でない値で作っている（S6）');
    });
    const accepted = call('freeeExportCreate_',
      [customer, world.destinationId, world.fileIds, true]);
    assert.equal(accepted.ok, true, '真偽値の true でも作れない');
  });

  // ================= fx 28〜38 の助け =================
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  const CRC_TABLE = (() => {
    const table = [];
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
      crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZip(entries, deflate) {
    const parts = [];
    const central = [];
    let offset = 0;
    entries.forEach((entry) => {
      const name = Buffer.from(entry.name, 'utf8');
      const raw = Buffer.isBuffer(entry.data) ?
        entry.data : Buffer.from(String(entry.data), 'utf8');
      const data = deflate ? zlib.deflateRawSync(raw) : raw;
      const method = deflate ? 8 : 0;
      const crc = crc32(raw);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(name.length, 26);
      parts.push(local, name, data);
      const dir = Buffer.alloc(46);
      dir.writeUInt32LE(0x02014b50, 0);
      dir.writeUInt16LE(20, 4);
      dir.writeUInt16LE(20, 6);
      dir.writeUInt16LE(0x0800, 8);
      dir.writeUInt16LE(method, 10);
      dir.writeUInt32LE(crc, 16);
      dir.writeUInt32LE(data.length, 20);
      dir.writeUInt32LE(raw.length, 24);
      dir.writeUInt16LE(name.length, 28);
      dir.writeUInt32LE(offset, 42);
      central.push(dir, name);
      offset += local.length + name.length + data.length;
    });
    const centralBuffer = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuffer.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat(parts.concat([centralBuffer, eocd]));
  }

  function colName(index) {
    let value = Number(index);
    let result = '';
    while (value > 0) {
      value -= 1;
      result = String.fromCharCode(65 + (value % 26)) + result;
      value = Math.floor(value / 26);
    }
    return result;
  }

  function sheetXml(rows, columns) {
    let xml = '<?xml version="1.0" encoding="UTF-8"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetData>';
    for (let row = 1; row <= rows; row += 1) {
      xml += '<row r="' + row + '">';
      for (let column = 1; column <= columns; column += 1) {
        xml += '<c r="' + colName(column) + row + '" s="1"><v>' +
          (row * 10 + column) + '</v></c>';
      }
      xml += '</row>';
    }
    return xml + '</sheetData></worksheet>';
  }

  function xlsxBytes(xml, deflate) {
    return buildZip([{name: 'xl/worksheets/sheet1.xml', data: xml}], deflate);
  }

  function exportUrl(exportFileId) {
    return 'https://www.googleapis.com/drive/v3/files/' +
      encodeURIComponent(String(exportFileId)) + '/export?mimeType=' +
      encodeURIComponent(XLSX_MIME);
  }

  function customerFor(world) {
    const base = call('getCustomerById', [CUSTOMER_ID]);
    return Object.assign({}, base, {destinationSpreadsheetId: world.destinationId});
  }

  function downloadLogs() {
    return gas.stubs.getLogLines()
      .filter((line) => line.startsWith('FREEE_EXPORT_DOWNLOAD '))
      .map((line) => JSON.parse(line.slice('FREEE_EXPORT_DOWNLOAD '.length)));
  }

  function transient(message, code) {
    const error = new Error(message === undefined ? 'Transient failure' : message);
    if (code !== undefined) error.code = code;
    return error;
  }

  /** 読取の均しの待ちを混ぜないよう、枠を空にしてから作る。 */
  function runCreate(world, options = {}) {
    gas.call('resetApiReadWindow_');
    return createExport(world, options);
  }

  function createExportDirect(world) {
    const customer = customerFor(world);
    gas.call('resetApiReadWindow_');
    return gas.call('freeeExportCreate_',
      [customer, world.destinationId, world.fileIds, false]);
  }

  // ================= fx 28: 一時的な失敗のやり直し =================
  test('fx 28: create が Transient failure で 3 回落ちて次に成功すると、待ち 3 回で作れる', () => {
    gas.call('resetApiReadWindow_');
    const world = simpleWorld();
    gas.stubs.setDriveCreateFailures([
      {message: 'Transient failure'},
      {message: 'Transient failure'},
      {message: 'Transient failure'}
    ]);
    const result = runCreate(world);
    assert.equal(result.ok, true, 'やり直して作れていない');
    assert.equal(result.created, true);
    assert.equal(auditRows().length, 1, '監査が 1 件でない');
    const sleeps = gas.stubs.getSleepCalls();
    assert.equal(sleeps.length, 3, '待ちが 1・2・3 回でない: ' + JSON.stringify(sleeps));
    assert.equal(gas.stubs.getDriveCreateCount(), 1, '作れたファイルが 1 つでない');
    const retryLogs = gas.stubs.getLogLines()
      .filter((line) => line.startsWith('FREEE_EXPORT retry create '));
    assert.deepEqual(retryLogs, [
      'FREEE_EXPORT retry create 1',
      'FREEE_EXPORT retry create 2',
      'FREEE_EXPORT retry create 3'
    ]);
    assert.equal(gas.stubs.getDriveRemovedIds().length, 0);
  });

  // ================= fx 29: 4 回とも失敗 =================
  test('fx 29: create が 4 回とも一時的に失敗すると、呼出し 4 回で GOOGLE_TEMPORARY', () => {
    gas.call('resetApiReadWindow_');
    const world = simpleWorld();
    gas.stubs.setDriveCreateFailures([
      {message: 'Transient failure'},
      {message: 'Transient failure'},
      {message: 'Transient failure'},
      {message: 'Transient failure'}
    ]);
    const realCreate = gas.context.Drive.Files.create;
    let calls = 0;
    gas.context.Drive.Files.create = function() {
      calls += 1;
      return realCreate.apply(this, arguments);
    };
    try {
      var result = runCreate(world);
    } finally {
      gas.context.Drive.Files.create = realCreate;
    }
    expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
    assert.equal(calls, 4, '呼出しがちょうど 4 回でない');
    assert.equal(auditRows().length, 0, '監査を書いている');
    assert.equal(gas.stubs.getDriveRemovedIds().length, 0);
    assert.equal(gas.stubs.getDriveCreateCount(), 0, '作ってしまっている');
  });

  // ================= fx 30: 作った後に投げる =================
  test('fx 30: create が作った後に失敗しても、次のファイルを使い、余りは 61 分後に消える', () => {
    gas.call('resetApiReadWindow_');
    const now = Date.now();
    const world = simpleWorld();
    gas.stubs.setClock(now - 61 * 60000);
    gas.stubs.setDriveCreateFailures([
      {message: 'Transient failure', afterCreate: true}
    ]);
    const result = runCreate(world);
    assert.equal(result.ok, true, '次の create で作れていない');
    assert.equal(world.work.fileIds.length, 2, '2 つ作られていない');
    const firstId = world.work.fileIds[0];
    assert.notEqual(result.exportSpreadsheetId, firstId, '1 つ目を返している');
    assert.equal(result.exportSpreadsheetId, world.work.fileIds[1], '2 つ目を返していない');
    assert.ok(gas.stubs.getSpreadsheetIds().indexOf(firstId) >= 0,
      '1 つ目が残っていない');
    assert.equal(auditRows().length, 1, '監査が 1 件でない');

    gas.stubs.setClock(now);
    const later = runCreate(world);
    assert.equal(later.ok, true);
    assert.ok(gas.stubs.getDriveRemovedIds().indexOf(firstId) >= 0,
      '61 分後の実行で 1 つ目が消えていない');
    assert.equal(gas.stubs.getSpreadsheetIds().indexOf(firstId), -1);
  });

  // ================= fx 31: それぞれの呼出し =================
  test('fx 31: open・name・meta・write・verify は 1 回失敗ならやり直し、ずっと失敗なら GOOGLE_TEMPORARY', () => {
    gas.call('resetApiReadWindow_');
    // open（SpreadsheetApp.openById）: 検証の 1 回目の後を失敗させる。
    let world = simpleWorld();
    let real = gas.context.SpreadsheetApp.openById;
    let opens = 0;
    let mode = 'once';
    gas.context.SpreadsheetApp.openById = function(id) {
      if (String(id) === world.destinationId) {
        opens += 1;
        if (opens >= 2 && (mode === 'forever' || opens === 2)) {
          throw transient('Transient failure');
        }
      }
      return real.call(this, id);
    };
    try {
      let result = runCreate(world);
      assert.equal(result.ok, true, 'open の 1 回の失敗をやり直せていない');
      assert.equal(gas.stubs.getSleepCalls().length, 1);
      world = simpleWorld();
      opens = 0;
      mode = 'forever';
      result = runCreate(world);
      expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
      assert.equal(gas.stubs.getSleepCalls().length, 3, 'open を 4 回試していない');
      assert.equal(gas.stubs.getDriveCreateCount(), 0);
    } finally {
      gas.context.SpreadsheetApp.openById = real;
    }

    // name（DriveApp.getFileById(destinationId).getName()）
    world = simpleWorld();
    real = gas.context.DriveApp.getFileById;
    let destinationGets = 0;
    mode = 'once';
    gas.context.DriveApp.getFileById = function(id) {
      if (String(id) === world.destinationId) {
        destinationGets += 1;
        if (destinationGets >= 2 && (mode === 'forever' || destinationGets === 2)) {
          throw transient('Transient failure');
        }
      }
      return real.call(this, id);
    };
    try {
      let result = runCreate(world);
      assert.equal(result.ok, true, 'name の 1 回の失敗をやり直せていない');
      assert.equal(gas.stubs.getSleepCalls().length, 1);
      world = simpleWorld();
      destinationGets = 0;
      mode = 'forever';
      result = runCreate(world);
      expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
      assert.equal(gas.stubs.getSleepCalls().length, 3, 'name を 4 回試していない');
      assert.equal(gas.stubs.getDriveCreateCount(), 0);
    } finally {
      gas.context.DriveApp.getFileById = real;
    }

    // meta（Sheets.Spreadsheets.get）
    world = simpleWorld();
    real = gas.context.Sheets.Spreadsheets.get;
    let metas = 0;
    mode = 'once';
    gas.context.Sheets.Spreadsheets.get = function() {
      metas += 1;
      if (mode === 'forever' || metas === 1) throw transient('Transient failure');
      return real.apply(this, arguments);
    };
    try {
      let result = runCreate(world);
      assert.equal(result.ok, true, 'meta の 1 回の失敗をやり直せていない');
      assert.equal(gas.stubs.getSleepCalls().length, 1);
      world = simpleWorld();
      metas = 0;
      mode = 'forever';
      result = runCreate(world);
      expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
      assert.equal(gas.stubs.getSleepCalls().length, 3, 'meta を 4 回試していない');
      assert.equal(gas.stubs.getDriveRemovedIds().length, 1,
        '失敗した一時ファイルを消していない');
      assert.equal(gas.stubs.getSpreadsheetIds().filter((id) =>
        id.indexOf('drive_created_') === 0).length, 0, '一時ファイルが残っている');
      assert.equal(auditRows().length, 0);
    } finally {
      gas.context.Sheets.Spreadsheets.get = real;
    }

    // write（Sheets.Spreadsheets.batchUpdate）
    world = simpleWorld();
    real = gas.context.Sheets.Spreadsheets.batchUpdate;
    let writes = 0;
    mode = 'once';
    gas.context.Sheets.Spreadsheets.batchUpdate = function() {
      writes += 1;
      if (mode === 'forever' || writes === 1) throw transient('Transient failure');
      return real.apply(this, arguments);
    };
    try {
      let result = runCreate(world);
      assert.equal(result.ok, true, 'write の 1 回の失敗をやり直せていない');
      assert.equal(gas.stubs.getSleepCalls().length, 1);
      assert.equal(writes, 2);
      world = simpleWorld();
      writes = 0;
      mode = 'forever';
      result = runCreate(world);
      expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
      assert.equal(gas.stubs.getSleepCalls().length, 3, 'write を 4 回試していない');
      assert.equal(writes, 4);
      assert.equal(gas.stubs.getDriveRemovedIds().length, 1,
        '失敗した一時ファイルを消していない');
      assert.equal(gas.stubs.getSpreadsheetIds().filter((id) =>
        id.indexOf('drive_created_') === 0).length, 0, '一時ファイルが残っている');
    } finally {
      gas.context.Sheets.Spreadsheets.batchUpdate = real;
    }

    // verify（freeeVerifyWritten_ → 一時ファイルの batchGet）
    world = simpleWorld();
    real = gas.context.Sheets.Spreadsheets.Values.batchGet;
    let verifies = 0;
    mode = 'once';
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      if (String(spreadsheetId).indexOf('drive_created_') === 0) {
        verifies += 1;
        if (mode === 'forever' || verifies === 1) throw transient('Transient failure');
      }
      return real.call(this, spreadsheetId, request);
    };
    try {
      let result = runCreate(world);
      assert.equal(result.ok, true, 'verify の 1 回の失敗をやり直せていない');
      assert.equal(gas.stubs.getSleepCalls().length, 1);
      assert.equal(verifies, 2);
      world = simpleWorld();
      verifies = 0;
      mode = 'forever';
      result = runCreate(world);
      expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
      assert.equal(gas.stubs.getSleepCalls().length, 3, 'verify を 4 回試していない');
      assert.equal(verifies, 4);
      assert.equal(gas.stubs.getDriveRemovedIds().length, 1,
        '失敗した一時ファイルを消していない');
      assert.equal(gas.stubs.getSpreadsheetIds().filter((id) =>
        id.indexOf('drive_created_') === 0).length, 0, '一時ファイルが残っている');
    } finally {
      gas.context.Sheets.Spreadsheets.Values.batchGet = real;
    }

    // 転記シートの読取（freeeReadDestination_）も文の一時的な失敗でやり直す。
    gas.call('resetApiReadWindow_');
    world = simpleWorld();
    real = gas.context.Sheets.Spreadsheets.Values.batchGet;
    let destinationReads = 0;
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      if (String(spreadsheetId) === String(world.destinationId)) {
        destinationReads += 1;
        if (destinationReads === 1) throw transient('Transient failure');
      }
      return real.call(this, spreadsheetId, request);
    };
    try {
      const readResult = runCreate(world);
      assert.equal(readResult.ok, true, '転記シートの読取をやり直せていない');
      assert.equal(destinationReads, 2, '転記シートを 2 回読んでいない');
      assert.equal(gas.stubs.getSleepCalls().length, 1);
    } finally {
      gas.context.Sheets.Spreadsheets.Values.batchGet = real;
    }
  });

  // ================= fx 32: 一時的でない誤り =================
  test('fx 32: 一時的でない誤り（write・audit・数字・認可）はやり直さず今と同じ止まり方', () => {
    gas.call('resetApiReadWindow_');
    const classify = (expr) => gas.call('freeeTransientError_', [gas.evaluate(expr)]);
    assert.equal(classify("new Error('500 行目が不正')"), false,
      '文の中の数字だけで一時的とみなしている');
    assert.equal(classify("new AuthorizationError('架空')"), false,
      '認可の誤りを一時的とみなしている');
    assert.equal(classify("Object.assign(new Error('x'), {code: 503})"), true);
    assert.equal(classify("new Error('Service Sheets failed while accessing document')"), true);
    assert.equal(classify("new Error('サーバーエラーが発生しました')"), true);

    // write failed は 1 回で同じ誤りを投げる。
    let world = simpleWorld();
    let before = gas.stubs.getSpreadsheetIds().slice().sort();
    const writeError = new Error('write failed');
    const realBatchUpdate = gas.context.Sheets.Spreadsheets.batchUpdate;
    let writeCalls = 0;
    gas.context.Sheets.Spreadsheets.batchUpdate = function() {
      writeCalls += 1;
      throw writeError;
    };
    try {
      const thrown = caught(() => createExportDirect(world));
      assert.equal(thrown, writeError, '同じ誤りを投げていない');
    } finally {
      gas.context.Sheets.Spreadsheets.batchUpdate = realBatchUpdate;
    }
    assert.equal(writeCalls, 1, 'やり直している');
    assert.equal(gas.stubs.getSleepCalls().length, 0);
    assert.equal(gas.stubs.getDriveRemovedIds().length, 1);
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);

    // 「500 行目が不正」も数字だけなのでやり直さない。
    world = simpleWorld();
    const lineError = new Error('500 行目が不正');
    const realBatchUpdate2 = gas.context.Sheets.Spreadsheets.batchUpdate;
    let lineCalls = 0;
    gas.context.Sheets.Spreadsheets.batchUpdate = function() {
      lineCalls += 1;
      throw lineError;
    };
    try {
      const thrown = caught(() => createExportDirect(world));
      assert.equal(thrown, lineError, '同じ誤りを投げていない');
    } finally {
      gas.context.Sheets.Spreadsheets.batchUpdate = realBatchUpdate2;
    }
    assert.equal(lineCalls, 1, '数字だけでやり直している');
    assert.equal(gas.stubs.getSleepCalls().length, 0);

    // audit failed は今までどおり例外（日本語の包みは webAppInvoke_ が作る）。
    world = simpleWorld();
    const realAudit = gas.context.appendAudit;
    gas.context.appendAudit = function() { throw new Error('audit failed'); };
    let auditThrown;
    try {
      auditThrown = caught(() => runCreate(world));
    } finally {
      gas.context.appendAudit = realAudit;
    }
    assert.match(String(auditThrown.message), /audit failed/);
    assert.equal(gas.stubs.getSleepCalls().length, 0);

    // appendAudit は一時的に見える誤りでもやり直さない（1 回だけ）。
    world = simpleWorld();
    before = gas.stubs.getSpreadsheetIds().slice().sort();
    const auditTransient = new Error('Transient failure');
    const realAudit2 = gas.context.appendAudit;
    let auditCalls = 0;
    gas.context.appendAudit = function() {
      auditCalls += 1;
      throw auditTransient;
    };
    try {
      const thrown = caught(() => createExportDirect(world));
      assert.equal(thrown, auditTransient, '同じ誤りを投げていない');
    } finally {
      gas.context.appendAudit = realAudit2;
    }
    assert.equal(auditCalls, 1, 'appendAudit をやり直している');
    assert.equal(gas.stubs.getSleepCalls().length, 0);
    assert.equal(gas.stubs.getDriveRemovedIds().length, 1);
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);

    // 認可の誤りは今までどおり AuthorizationError の日本語の文。
    world = simpleWorld();
    gas.call('resetApiReadWindow_');
    const auth = caught(() => gas.call('webAppCreateFreeeExport',
      ['K9999', world.destinationId, world.fileIds, {}]));
    assert.ok(auth, '認可の誤りで例外が出ていない');
    assert.notEqual(auth.name, 'GOOGLE_TEMPORARY');
    assert.equal(String(auth.message).indexOf('Google 側の一時的な不具合'), -1,
      '認可の誤りを一時的な失敗にしている');
    assert.equal(gas.stubs.getSleepCalls().length, 0);
    assert.equal(gas.stubs.getDriveCreateCount(), 0);
  });

  // ================= fx 33: 429 と Quota exceeded =================
  test('fx 33: 429・Quota exceeded は最後に今ある日本語の文（1分ほど待って）で投げる', () => {
    gas.call('resetApiReadWindow_');
    let world = simpleWorld();
    gas.stubs.setDriveCreateFailures([
      {message: 'Too many requests', code: 429},
      {message: 'Too many requests', code: 429},
      {message: 'Too many requests', code: 429},
      {message: 'Too many requests', code: 429}
    ]);
    const quota = caught(() => runCreate(world));
    assert.ok(quota, '429 で例外が出ていない');
    assert.match(String(quota.message), /1分ほど待って/,
      '今ある日本語の文で投げていない: ' + String(quota.message));
    assert.equal(gas.stubs.getSleepCalls().length, 3);
    assert.equal(auditRows().length, 0);

    world = simpleWorld();
    const realBatchUpdate = gas.context.Sheets.Spreadsheets.batchUpdate;
    let calls = 0;
    gas.context.Sheets.Spreadsheets.batchUpdate = function() {
      calls += 1;
      throw new Error('Quota exceeded for quota metric');
    };
    let exceeded;
    try {
      exceeded = caught(() => runCreate(world));
    } finally {
      gas.context.Sheets.Spreadsheets.batchUpdate = realBatchUpdate;
    }
    assert.ok(exceeded, 'Quota exceeded で例外が出ていない');
    assert.match(String(exceeded.message), /1分ほど待って/,
      '今ある日本語の文で投げていない: ' + String(exceeded.message));
    assert.equal(calls, 1, 'Quota exceeded をやり直している');
  });

  // ================= fx 34: 待ちの合計の上限 =================
  test('fx 34: 待ちの合計が 30 秒を超えない（RETRY_BASE_BACKOFF_MS を大きくして確かめる）', () => {
    gas.call('resetApiReadWindow_');
    const world = simpleWorld();
    gas.evaluate('SETTINGS.RETRY_BASE_BACKOFF_MS = 11000;');
    gas.stubs.setDriveCreateFailures([
      {message: 'Transient failure'},
      {message: 'Transient failure'},
      {message: 'Transient failure'},
      {message: 'Transient failure'}
    ]);
    const realCreate = gas.context.Drive.Files.create;
    let calls = 0;
    gas.context.Drive.Files.create = function() {
      calls += 1;
      return realCreate.apply(this, arguments);
    };
    let result;
    try {
      result = runCreate(world);
    } finally {
      gas.context.Drive.Files.create = realCreate;
    }
    expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
    const sleeps = gas.stubs.getSleepCalls();
    const total = sleeps.reduce((sum, value) => sum + value, 0);
    assert.ok(total <= 30000, '待ちの合計が 30 秒を超えている: ' + total);
    assert.equal(sleeps.length, 1, '上限を超える前に止まっていない: ' + sleeps.length);
    assert.equal(calls, 2, '上限を超えても呼び続けている: ' + calls);
  });

  // ================= fx 35: 取り出しの正常 =================
  test('fx 35: 取り出しの正常では、監査の後に取り出し、正しい URL・MIME・Authorization で xlsx を返す', () => {
    gas.call('resetApiReadWindow_');
    const world = simpleWorld();
    const zip = xlsxBytes(sheetXml(2, 2), true);
    const realAudit = gas.context.appendAudit;
    const realFetch = gas.context.UrlFetchApp.fetch;
    let auditSeen = false;
    let fetchSawAudit = false;
    gas.context.appendAudit = function() {
      auditSeen = true;
      return realAudit.apply(this, arguments);
    };
    gas.context.UrlFetchApp.fetch = function() {
      fetchSawAudit = auditSeen;
      return realFetch.apply(this, arguments);
    };
    gas.stubs.setUrlFetchHandler(() => ({code: 200, bytes: zip}));
    let result;
    try {
      result = runCreate(world);
    } finally {
      gas.context.appendAudit = realAudit;
      gas.context.UrlFetchApp.fetch = realFetch;
      gas.stubs.setUrlFetchHandler(null);
    }
    assert.equal(fetchSawAudit, true, '監査の前に取り出している');
    assert.equal(result.ok, true, '作れていない');
    assert.equal(result.downloadProblem, null);
    assert.ok(result.download, 'download が無い');
    assert.equal(result.download.mimeType, XLSX_MIME);
    assert.equal(result.download.bytes, zip.length);
    assert.deepEqual(Buffer.from(result.download.base64, 'base64'), zip);
    const calls = gas.stubs.getUrlFetchCalls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, exportUrl(result.exportSpreadsheetId),
      'URL が違う');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.Authorization,
      'Bearer ' + gas.stubs.getFakeOAuthToken(), 'Authorization が違う');
    assert.equal(calls[0].muteHttpExceptions, true);
    const logs = downloadLogs();
    assert.equal(logs.length, 1, '記録が 1 行でない');
    assert.deepEqual(Object.keys(logs[0]),
      ['problem', 'bytes', 'rowCheck', 'retries', 'ms']);
    assert.equal(logs[0].problem, null);
    assert.equal(logs[0].bytes, zip.length);
    assert.equal(logs[0].rowCheck, 'OK');
    assert.equal(logs[0].retries, 0);
    assert.equal(typeof logs[0].ms, 'number');
    assert.equal(auditRows().length, 1);
  });

  // ================= fx 36: 取り出しの失敗 =================
  test('fx 36: 取り出しに失敗しても ok: true・download: null で、それぞれの downloadProblem・一時ファイルは残る', () => {
    gas.call('resetApiReadWindow_');
    function expectFailure(problem, responses, options = {}) {
      const world = simpleWorld();
      gas.stubs.setUrlFetchResponses(responses);
      const result = runCreate(world);
      assert.equal(result.ok, true, problem + ': 作ることまで失敗にしている');
      assert.equal(result.created, true);
      assert.equal(result.download, null, problem + ': download が付いている');
      assert.equal(result.downloadProblem, problem, problem + ': downloadProblem が違う');
      assert.ok(gas.stubs.getSpreadsheetIds().indexOf(result.exportSpreadsheetId) >= 0,
        problem + ': 一時ファイルが消えている');
      assert.equal(gas.stubs.getDriveRemovedIds().length, 0,
        problem + ': 一時ファイルを消している');
      assert.equal(auditRows().length, 1, problem + ': 監査が 1 件でない');
      const logs = downloadLogs();
      assert.equal(logs.length, 1, problem + ': 記録が 1 行でない');
      assert.equal(logs[0].problem, problem);
      if (options.rowCheck) {
        assert.equal(logs[0].rowCheck, options.rowCheck,
          problem + ': rowCheck が違う');
      }
      if (options.retries !== undefined) {
        assert.equal(logs[0].retries, options.retries);
      }
      return {world, result, logs};
    }

    expectFailure('HTTP_ERROR', [{code: 403, body: 'no'}], {rowCheck: 'NONE'});
    expectFailure('HTTP_ERROR', [{code: 404, body: 'no'}], {rowCheck: 'NONE'});
    expectFailure('NOT_XLSX', [{code: 200, bytes: [1, 2, 3]}], {rowCheck: 'NONE'});
    expectFailure('NOT_XLSX', [{code: 200, bytes: []}], {rowCheck: 'NONE'});
    const big = Buffer.alloc(8 * 1024 * 1024 + 1);
    big[0] = 0x50;
    big[1] = 0x4b;
    expectFailure('TOO_LARGE', [{code: 200, bytes: big}], {rowCheck: 'NONE'});

    const mismatch = xlsxBytes(sheetXml(3, 2), true);
    expectFailure('ROW_COUNT', [{code: 200, bytes: mismatch}],
      {rowCheck: 'MISMATCH'});
    // 空のセル（自己終了）の後の別のセルの <v> と取り違えない。
    const tricky = '<worksheet><sheetData>' +
      '<row r="1"><c r="A1"><v>1</v></c></row>' +
      '<row r="2"><c r="B2" s="1"/></row>' +
      '<row r="3"><c r="A3"><v>2</v></c></row>' +
      '</sheetData></worksheet>';
    expectFailure('ROW_COUNT', [{code: 200, bytes: xlsxBytes(tricky, false)}],
      {rowCheck: 'MISMATCH'});

    // 500 が続く → TEMPORARY（4 回試す）。
    expectFailure('TEMPORARY', [
      {code: 500, body: 'err'}, {code: 500, body: 'err'},
      {code: 500, body: 'err'}, {code: 500, body: 'err'}
    ], {rowCheck: 'NONE', retries: 3});
    assert.equal(gas.stubs.getUrlFetchCalls().length, 4, '500 を 4 回試していない');
    assert.equal(gas.stubs.getSleepCalls().length, 3);

    // fetch 自体が投げる → 503 と同じくやり直し、最後は TEMPORARY。
    expectFailure('TEMPORARY', [
      {throw: true}, {throw: true}, {throw: true}, {throw: true}
    ], {rowCheck: 'NONE', retries: 3});
    assert.equal(gas.stubs.getUrlFetchCalls().length, 4);

    // 503 の後で成功すれば取り出せる。
    const world = simpleWorld();
    const zip = xlsxBytes(sheetXml(2, 2), true);
    gas.stubs.setUrlFetchResponses([
      {code: 503, body: 'err'},
      {code: 200, bytes: zip}
    ]);
    const retried = runCreate(world);
    assert.equal(retried.ok, true);
    assert.equal(retried.downloadProblem, null);
    assert.ok(retried.download, '503 の後の成功で download が無い');
    assert.equal(retried.download.bytes, zip.length);
    assert.equal(gas.stubs.getUrlFetchCalls().length, 2);
    assert.equal(downloadLogs()[0].retries, 1);

    // 空のシート（セルが 1 つも無い）は ROW_COUNT（UNREADABLE で通さない）。
    expectFailure('ROW_COUNT',
      [{code: 200, bytes: xlsxBytes('<worksheet><sheetData/></worksheet>', true)}],
      {rowCheck: 'MISMATCH'});
    expectFailure('ROW_COUNT', [{code: 200, bytes: xlsxBytes(
      '<worksheet><sheetData><row r="1"/><row r="2"></row></sheetData></worksheet>',
      true)}], {rowCheck: 'MISMATCH'});
    expectFailure('ROW_COUNT', [{code: 200, bytes: xlsxBytes(
      '<worksheet><cols><col min="1" max="1" width="20"/></cols><sheetData/></worksheet>',
      true)}], {rowCheck: 'MISMATCH'});

    // 403 で本文に rateLimitExceeded があればやり直す。
    const rateWorld = simpleWorld();
    const rateZip = xlsxBytes(sheetXml(2, 2), true);
    gas.stubs.setUrlFetchResponses([
      {code: 403, body: '{"error":{"errors":[{"reason":"rateLimitExceeded"}]}}'},
      {code: 200, bytes: rateZip}
    ]);
    const rateResult = runCreate(rateWorld);
    assert.equal(rateResult.ok, true, '403 rateLimitExceeded の後に成功していない');
    assert.equal(rateResult.downloadProblem, null);
    assert.ok(rateResult.download, 'rate limit の後の成功で download が無い');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 2,
      '403 rateLimitExceeded をやり直していない');
    assert.equal(downloadLogs()[0].retries, 1);
  });

  // ================= fx 37: 行数が読めない =================
  test('fx 37: unzip が投げる・セルの形が違うときは download を渡し、rowCheck は UNREADABLE', () => {
    gas.call('resetApiReadWindow_');
    function expectUnreadable(label, bytes, expectOkRow) {
      const world = simpleWorld();
      gas.stubs.setUrlFetchResponses([{code: 200, bytes: bytes}]);
      const result = runCreate(world);
      assert.equal(result.ok, true, label + ': 作れていない');
      assert.equal(result.downloadProblem, null, label + ': 止めている');
      assert.ok(result.download, label + ': download が渡っていない');
      assert.deepEqual(Buffer.from(result.download.base64, 'base64'), bytes);
      const logs = downloadLogs();
      assert.equal(logs.length, 1);
      assert.equal(logs[0].problem, null);
      assert.equal(logs[0].rowCheck, expectOkRow || 'UNREADABLE',
        label + ': rowCheck が UNREADABLE でない');
      assert.equal(auditRows().length, 1);
    }
    const broken = Buffer.concat([Buffer.from('PK'), Buffer.from('not a zip')]);
    expectUnreadable('unzip が投げる', broken);
    const noCells = '<worksheet><sheetData><row r="1">' +
      '<c><v>1</v></c><c t="inlineStr"><is><t>文字</t></is></c>' +
      '</row></sheetData></worksheet>';
    expectUnreadable('セルの形が違う', xlsxBytes(noCells, true));

    // 32 列 × 300 行でも正しい行数を取り、速く終わる（後戻りしない）。
    const largeXml = sheetXml(300, 32);
    assert.ok(largeXml.length > 100000);
    const started = Date.now();
    const rowResult = gas.call('freeeExportDownloadRowCheck_', [
      Array.from(xlsxBytes(largeXml, true)), 300
    ]);
    assert.equal(rowResult.rowCheck, 'OK', '32 列 × 300 行の行数が合わない');
    assert.ok(Date.now() - started < 5000, '行数の確かめが遅すぎる');
  });

  // ================= fx 38: 記録・返事に秘密を出さない =================
  test('fx 38: 記録と返事に、トークン・ファイルの ID（exportSpreadsheetId を除く）・摘要を出さない', () => {
    gas.call('resetApiReadWindow_');
    const secretNote = '架空の秘密摘要XYZ';
    const world = buildWorld({
      inputRows: [{txId: 'TX-3801', expense: 1000, description: secretNote}],
      importRows: [{amount: 1000, debitTax: TAX_10, creditTax: '対象外', note: secretNote}],
      txs: [{txId: 'TX-3801', amount: 1000}]
    });
    const zip = xlsxBytes(sheetXml(2, 2), false);
    gas.stubs.clearLogs();
    gas.stubs.setDriveCreateFailures([
      {message: 'Transient failure ' + secretNote}
    ]);
    gas.stubs.setUrlFetchResponses([{code: 200, bytes: zip}]);
    const result = runCreate(world);
    assert.equal(result.ok, true);
    assert.ok(result.download, 'download が無い');
    const token = gas.stubs.getFakeOAuthToken();
    const exportId = result.exportSpreadsheetId;
    const logs = gas.stubs.getLogLines().join('\n');
    assert.equal(logs.indexOf(token), -1, '記録にトークンが出ている');
    assert.equal(logs.indexOf(exportId), -1, '記録にファイル ID が出ている');
    assert.equal(logs.indexOf(world.destinationId), -1, '記録に転記先 ID が出ている');
    assert.equal(logs.indexOf(secretNote), -1, '記録に摘要・誤りの文が出ている');
    assert.ok(gas.stubs.getLogLines().some((line) =>
      line === 'FREEE_EXPORT retry create 1'), 'やり直しの記録が無い');
    assert.ok(downloadLogs().length === 1, '取り出しの記録が無い');

    const replyText = JSON.stringify(result);
    assert.equal(replyText.indexOf(token), -1, '返事にトークンが出ている');
    assert.equal(replyText.indexOf(secretNote), -1, '返事に摘要が出ている');
    const withoutExportId = plain(result);
    delete withoutExportId.exportSpreadsheetId;
    assert.equal(JSON.stringify(withoutExportId).indexOf(exportId), -1,
      'exportSpreadsheetId 以外にファイル ID が出ている');
  });

  // ================= fx 39: 監査の失敗は画面の入口でも一時的な失敗にしない =================
  test('fx 39: 監査が一時的に見える文で投げても、画面の入口から GOOGLE_TEMPORARY にしない', () => {
    gas.call('resetApiReadWindow_');
    const world = simpleWorld();
    const before = gas.stubs.getSpreadsheetIds().slice().sort();
    const auditError = new Error('Transient failure while auditing');
    const realAudit = gas.context.appendAudit;
    gas.context.appendAudit = function() { throw auditError; };
    let thrown;
    try {
      thrown = caught(() => gas.call('webAppCreateFreeeExport',
        [CUSTOMER_ID, world.destinationId, world.fileIds, {}]));
    } finally {
      gas.context.appendAudit = realAudit;
    }
    assert.ok(thrown, '監査の失敗で例外が出ていない');
    assert.notEqual(thrown.name, 'GOOGLE_TEMPORARY');
    assert.notEqual(thrown.code, 'GOOGLE_TEMPORARY');
    assert.equal(String(thrown.message).indexOf('Google 側の一時的な不具合'), -1,
      '監査の失敗を GOOGLE_TEMPORARY にしている');
    assert.ok(String(thrown.message).indexOf('Transient failure while auditing') >= 0,
      String(thrown.message));
    assert.equal(gas.stubs.getSleepCalls().length, 0, '監査をやり直している');
    assert.equal(gas.stubs.getDriveRemovedIds().length, 1, '一時ファイルを消していない');
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before);
    assert.equal(auditRows().length, 0);
  });

  // ================= fx 40: 4 分の上限と 2 か所の失敗の合計 =================
  test('fx 40: 2 か所以上が失敗しても待ちは 30 秒以内、4 分を過ぎたらやり直さず取り出しもしない', () => {
    gas.call('resetApiReadWindow_');
    const realDateNow = Date.now;
    let offset = 0;
    gas.evaluate('globalThis.__savedTestRandom = Math.random;' +
      'Math.random = function() { return 0; };');
    try {
      // 読取で 1 回（9000）＋ create で 1 回（9000）待ち、2 回目の create は
      // 18000 を足すと予算を超えるので待たずに投げる。
      let world = simpleWorld();
      gas.evaluate('SETTINGS.RETRY_BASE_BACKOFF_MS = 9000;');
      const realBatchGet = gas.context.Sheets.Spreadsheets.Values.batchGet;
      let destinationReads = 0;
      gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
        if (String(spreadsheetId) === String(world.destinationId)) {
          destinationReads += 1;
          if (destinationReads === 1) throw transient('Transient failure');
        }
        return realBatchGet.call(this, spreadsheetId, request);
      };
      gas.stubs.setDriveCreateFailures([
        {message: 'Transient failure'}, {message: 'Transient failure'}
      ]);
      let result;
      try {
        result = runCreate(world);
      } finally {
        gas.context.Sheets.Spreadsheets.Values.batchGet = realBatchGet;
      }
      expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
      const sleeps = gas.stubs.getSleepCalls();
      const total = sleeps.reduce((sum, value) => sum + value, 0);
      assert.ok(total <= 30000, '待ちの合計が 30 秒を超えている: ' + total);
      assert.deepEqual(sleeps, [9000, 9000],
        '読取と create で待ちの予算を共有していない: ' + JSON.stringify(sleeps));
      assert.equal(destinationReads, 2, '読取の回数が変わっている');
      assert.equal(auditRows().length, 0);
      assert.equal(gas.stubs.getDriveCreateCount(), 0);

      // 4 分を過ぎた retry はやり直さない。
      world = simpleWorld();
      const noRetry = gas.evaluate("(function() {" +
        "var calls = 0;" +
        "var retry = {sleptMs: 0, count: 0, startedAt: Date.now() - 4 * 60 * 1000 - 1};" +
        "try { freeeWithRetry_(retry, 'create', function() {" +
        "  calls += 1; throw new Error('Transient failure'); });" +
        "  return {calls: calls, threw: null};" +
        "} catch (error) { return {calls: calls, threw: String(error.message)}; }" +
        "})()");
      assert.equal(noRetry.calls, 1, '4 分を過ぎてもやり直している');
      assert.equal(noRetry.threw, 'Transient failure');
      assert.equal(gas.stubs.getSleepCalls().length, 0);

      Date.now = function() { return realDateNow() + offset; };

      // 4 分を過ぎてから create が一時的に失敗したら、やり直さない。
      world = simpleWorld();
      offset = 0;
      gas.stubs.setDriveCreateFailures([{message: 'Transient failure'}]);
      const realCreate = gas.context.Drive.Files.create;
      let createCalls = 0;
      gas.context.Drive.Files.create = function() {
        createCalls += 1;
        offset = 5 * 60 * 1000;
        return realCreate.apply(this, arguments);
      };
      try {
        result = runCreate(world);
      } finally {
        gas.context.Drive.Files.create = realCreate;
      }
      expectStop(result, 'GOOGLE_TEMPORARY', 'TEMPORARY');
      assert.equal(createCalls, 1, '4 分を過ぎた後にやり直している');
      assert.equal(gas.stubs.getSleepCalls().length, 0);
      assert.equal(auditRows().length, 0);

      // 4 分を過ぎたら取り出しを始めない（ok: true のまま TIME_BUDGET）。
      world = simpleWorld();
      offset = 0;
      const zip = xlsxBytes(sheetXml(2, 2), true);
      gas.stubs.setUrlFetchResponses([{code: 200, bytes: zip}]);
      const realAudit = gas.context.appendAudit;
      gas.context.appendAudit = function() {
        const output = realAudit.apply(this, arguments);
        offset = 5 * 60 * 1000;
        return output;
      };
      try {
        result = runCreate(world);
      } finally {
        gas.context.appendAudit = realAudit;
      }
      assert.equal(result.ok, true, '作ることまで失敗にしている');
      assert.equal(result.download, null);
      assert.equal(result.downloadProblem, 'TIME_BUDGET');
      assert.equal(gas.stubs.getUrlFetchCalls().length, 0,
        '4 分を過ぎても取り出しを始めている');
      const logs = downloadLogs();
      assert.equal(logs.length, 1);
      assert.equal(logs[0].problem, 'TIME_BUDGET');
      assert.equal(logs[0].rowCheck, 'NONE');
    } finally {
      Date.now = realDateNow;
      gas.evaluate('Math.random = globalThis.__savedTestRandom;' +
        'delete globalThis.__savedTestRandom;');
    }
  });

  // ================= fx 41: 数字の取り違えと足した文 =================
  test('fx 41: 「Max rows: 1500」はやり直さず、5.1 に足した文は当たる', () => {
    const classify = (expr) => gas.call('freeeTransientError_', [gas.evaluate(expr)]);
    assert.equal(classify("new Error('Max rows: 1500')"), false,
      '1500 を 500 と取り違えている');
    assert.equal(classify("new Error('Request timed out while accessing document')"), true);
    assert.equal(classify("new Error('The service is currently unavailable')"), true);
    assert.equal(classify("new Error('Service error: please retry')"), true);
    assert.equal(classify("new Error('サービスエラーが発生しました')"), true);
    assert.equal(classify("new Error('Service Sheets failed while accessing document')"), true);

    gas.call('resetApiReadWindow_');
    const world = simpleWorld();
    const realBatchGet = gas.context.Sheets.Spreadsheets.Values.batchGet;
    let reads = 0;
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      if (String(spreadsheetId) === String(world.destinationId)) {
        reads += 1;
        throw new Error('Max rows: 1500');
      }
      return realBatchGet.call(this, spreadsheetId, request);
    };
    let thrown;
    try {
      thrown = caught(() => runCreate(world));
    } finally {
      gas.context.Sheets.Spreadsheets.Values.batchGet = realBatchGet;
    }
    assert.ok(thrown, '読取の失敗で例外が出ていない');
    assert.ok(String(thrown.message).indexOf('Max rows: 1500') >= 0, String(thrown.message));
    assert.equal(String(thrown.message).indexOf('Google 側の一時的な不具合'), -1,
      '一時的な失敗にしている');
    assert.equal(reads, 1, '「1500」を 500 と取り違えてやり直している');
    assert.equal(gas.stubs.getSleepCalls().length, 0);
  });

  // ================= fx 42〜48 の助け（補助科目のカード） =================
  function seedCardTable(options = {}) {
    const accounts = options.accountNames || ['未払金', 'テストカード', '架空経費'];
    const candidates = options.candidates || ['テストカード'];
    const subCards = options.subCards || [];
    const mappings = options.mappings || {};
    const version = options.version === undefined ? 1 : options.version;
    const sheet = gas.stubs.getSpreadsheet('master').insertSheet('freeeカード科目',
      {maxRows: 20, maxColumns: 12});
    sheet.getRange(1, 1, 1, 12).setValues([['顧客ID', '勘定科目', 'カード候補', '対応',
      'CSVファイル名', 'CSVのSHA-256', 'CSV登録日時', 'CSV登録者', '対応更新日時',
      '対応更新者', '版', '補助のカード']]);
    sheet.getRange(2, 1, 1, 12).setValues([[
      CUSTOMER_ID, JSON.stringify(accounts), JSON.stringify(candidates),
      JSON.stringify(mappings), '勘定科目.csv', 'a'.repeat(64),
      '2026-01-01T00:00:00+09:00', 'old@example.com', '', '', version,
      subCards.length ? JSON.stringify(subCards) : ''
    ]]);
    return sheet;
  }

  function exportValuesOf(world, rowNumber) {
    return normalizeRow(exportedSheet(world).getRange(rowNumber, 1, 1, 32)
      .getValues()[0], 32);
  }

  function expectedValues(spec, changes) {
    const row = normalizeRow(importRow(spec), 32).map((value) =>
      isEmpty(value) ? '' : value);
    Object.keys(changes || {}).forEach((index) => { row[Number(index)] = changes[index]; });
    return row;
  }

  function diffIndices(actual, expected) {
    const result = [];
    for (let index = 0; index < 32; index += 1) {
      if (actual[index] !== expected[index]) result.push(index);
    }
    return result;
  }

  // ================= fx 42 =================
  test('fx 42: 取引先・出金は R＝未払金・U＝カード名、ほかの 30 列は元と同じ（S3）', () => {
    const label = '未払金／見本カード';
    const spec = {
      amount: 1000, date: serial('2026-11-01'), creditAccount: label,
      debitAccount: '架空経費', debitTax: TAX_10, creditTax: '対象外',
      note: '架空の摘要', item: '架空品目'
    };
    const world = buildWorld({
      cardName: label,
      inputRows: [{txId: 'TX-4201', expense: 1000, date: serial('2026-11-01')}],
      importRows: [spec],
      txs: [{txId: 'TX-4201', amount: 1000}]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const result = createExport(world);
    assert.equal(result.ok, true, JSON.stringify(result));
    const actual = exportValuesOf(world, 2);
    const original = expectedValues(spec);
    const expected = expectedValues(spec, {17: '未払金', 20: '見本カード'});
    assert.deepEqual(actual, expected, '分けた後の 32 セルが違う');
    assert.deepEqual(diffIndices(actual, original), [17, 20],
      '変わるセルが 2 セルでない（S3）');
    assert.equal(actual.filter((value) => value === label).length, 0,
      '組の名前がセルに残っている（S2）');
    const audits = auditRows();
    assert.equal(audits.length, 1);
    const after = JSON.parse(String(audits[0][10]));
    assert.equal(after.cardSubKind, 'PARTNER');
  });

  // ================= fx 43 =================
  test('fx 43: 取引先・入金は D＝未払金・G＝カード名。品目の出金・入金は X・J', () => {
    const partnerLabel = '未払金／見本カード';
    const partnerSpecs = [
      {amount: 1000, date: serial('2026-11-01'), creditAccount: partnerLabel,
        debitAccount: '架空経費', debitTax: TAX_10, creditTax: '対象外', note: '出金の摘要'},
      {amount: 3000, date: serial('2026-11-02'), debitAccount: partnerLabel,
        creditAccount: '架空売上', debitTax: '対象外', creditTax: TAX_10, note: '入金の摘要'}
    ];
    const partnerWorld = buildWorld({
      cardName: partnerLabel,
      inputRows: [
        {txId: 'TX-4301', expense: 1000, date: serial('2026-11-01')},
        {txId: 'TX-4302', income: 3000, date: serial('2026-11-02')}
      ],
      importRows: partnerSpecs,
      txs: [{txId: 'TX-4301', amount: 1000}, {txId: 'TX-4302', amount: -3000}]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const partnerResult = createExport(partnerWorld);
    assert.equal(partnerResult.ok, true, JSON.stringify(partnerResult));
    const expense = exportValuesOf(partnerWorld, 2);
    assert.deepEqual(expense, expectedValues(partnerSpecs[0],
      {17: '未払金', 20: '見本カード'}));
    assert.deepEqual(diffIndices(expense, expectedValues(partnerSpecs[0])), [17, 20]);
    const income = exportValuesOf(partnerWorld, 3);
    assert.deepEqual(income, expectedValues(partnerSpecs[1],
      {3: '未払金', 6: '見本カード'}));
    assert.deepEqual(diffIndices(income, expectedValues(partnerSpecs[1])), [3, 6]);
    assert.equal(JSON.parse(String(auditRows()[0][10])).cardSubKind, 'PARTNER');

    const itemLabel = '未払金／見本備品';
    const itemSpecs = [
      {amount: 1000, date: serial('2026-11-01'), creditAccount: itemLabel,
        debitAccount: '架空経費', debitTax: TAX_10, creditTax: '対象外', note: '品目出金'},
      {amount: 3000, date: serial('2026-11-02'), debitAccount: itemLabel,
        creditAccount: '架空売上', debitTax: '対象外', creditTax: TAX_10, note: '品目入金',
        item: ''}
    ];
    const itemWorld = buildWorld({
      cardName: itemLabel,
      inputRows: [
        {txId: 'TX-4311', expense: 1000, date: serial('2026-11-01')},
        {txId: 'TX-4312', income: 3000, date: serial('2026-11-02')}
      ],
      importRows: itemSpecs,
      txs: [{txId: 'TX-4311', amount: 1000}, {txId: 'TX-4312', amount: -3000}]
    });
    seedCardTable({subCards: [{kind: 'ITEM', name: '見本備品'}]});
    const itemResult = createExport(itemWorld);
    assert.equal(itemResult.ok, true, JSON.stringify(itemResult));
    const itemExpense = exportValuesOf(itemWorld, 2);
    assert.deepEqual(itemExpense, expectedValues(itemSpecs[0],
      {17: '未払金', 23: '見本備品'}));
    assert.deepEqual(diffIndices(itemExpense, expectedValues(itemSpecs[0])), [17, 23]);
    const itemIncome = exportValuesOf(itemWorld, 3);
    assert.deepEqual(itemIncome, expectedValues(itemSpecs[1],
      {3: '未払金', 9: '見本備品'}));
    assert.deepEqual(diffIndices(itemIncome, expectedValues(itemSpecs[1])), [3, 9]);
    const audits = auditRows();
    assert.equal(JSON.parse(String(audits[0][10])).cardSubKind, 'ITEM');
  });

  // ================= fx 44 =================
  test('fx 44: カード側の欄に値がある・どちら側か分からない・摘要が組の名前なら CARD_SIDE_INVALID で作らない（S2・S4）', () => {
    const label = '未払金／見本カード';
    const cases = [
      {name: '取引先に値がある', expectedReason: 'CARD_TAG_OCCUPIED',
        mutate: (row) => { row[20] = '既存取引先'; }},
      {name: 'どちら側か分からない（両方 false）', expectedReason: 'CARD_SIDE_UNCLEAR',
        mutate: (row) => { row[17] = '架空売上'; }},
      {name: 'どちら側か分からない（両方 true）', expectedReason: 'CARD_SIDE_UNCLEAR',
        mutate: (row) => { row[3] = label; }},
      {name: '摘要に組の名前が残る', expectedReason: 'LABEL_LEFT',
        mutate: (row) => { row[31] = label; }}
    ];
    cases.forEach((item) => {
      const spec = {
        amount: 1000, creditAccount: label, debitAccount: '架空経費',
        debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
      };
      const world = buildWorld({
        cardName: label,
        inputRows: [{txId: 'TX-4401', expense: 1000}],
        importRows: [spec],
        txs: [{txId: 'TX-4401', amount: 1000}]
      });
      seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
      const row = importRow(spec);
      item.mutate(row);
      importSheet(world).getRange(2, 1, 1, 32).setValues([row]);
      const before = gas.stubs.getSpreadsheetIds().slice().sort();
      const result = createExport(world);
      expectStop(result, 'CARD_SIDE_INVALID', 'CONTENT');
      assert.equal(result.created, false, item.name);
      assert.equal(result.stops[0].count, 1, item.name);
      assert.deepEqual(result.stops[0].rows,
        [{importRow: 2, reason: item.expectedReason}], item.name);
      assert.equal(gas.stubs.getDriveCreateCount(), 0, item.name + ' で作っている');
      assert.equal(auditRows().length, 0, item.name + ' で監査を書いている');
      assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before,
        item.name + ' で一時ファイルが残っている');
    });
  });

  // ================= fx 45 =================
  test('fx 45: B1 が親の科目だけなら CARD_NAME_NEEDS_SUB、補助が無い顧客は今どおり作れる（S5）', () => {
    const spec = {
      amount: 1000, creditAccount: '未払金', debitAccount: '架空経費',
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    };
    const world = buildWorld({
      cardName: '未払金',
      inputRows: [{txId: 'TX-4501', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-4501', amount: 1000}]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const refused = createExport(world);
    expectStop(refused, 'CARD_NAME_NEEDS_SUB', 'CONTENT');
    assert.equal(gas.stubs.getDriveCreateCount(), 0, 'CARD_NAME_NEEDS_SUB で作っている');

    const plainWorld = buildWorld({
      cardName: '未払金',
      inputRows: [{txId: 'TX-4502', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-4502', amount: 1000}]
    });
    seedCardTable({subCards: []});
    const accepted = createExport(plainWorld);
    assert.equal(accepted.ok, true, '補助の無い顧客で止まっている: ' + JSON.stringify(accepted));
    assert.deepEqual(exportValuesOf(plainWorld, 2), expectedValues(spec));
    const after = JSON.parse(String(auditRows()[0][10]));
    assert.equal(after.cardSubKind, null);
  });

  // ================= fx 46 =================
  test('fx 46: 一覧に無い組の名前は CARD_NAME_NOT_IN_FREEE で hasSubCards を付ける（S5）', () => {
    const missingLabel = '未払金／別カード';
    const spec = {
      amount: 1000, creditAccount: 'テストカード', debitAccount: '架空経費',
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    };
    const world = buildWorld({
      cardName: missingLabel,
      inputRows: [{txId: 'TX-4601', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-4601', amount: 1000}]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const result = createExport(world);
    expectStop(result, 'CARD_NAME_NOT_IN_FREEE', 'CONTENT');
    assert.equal(result.stops[0].cardName, missingLabel);
    assert.equal(result.stops[0].hasSubCards, true);
    assert.equal(gas.stubs.getDriveCreateCount(), 0);

    const plainWorld = buildWorld({
      cardName: missingLabel,
      inputRows: [{txId: 'TX-4602', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-4602', amount: 1000}]
    });
    seedCardTable({subCards: []});
    const plainResult = createExport(plainWorld);
    expectStop(plainResult, 'CARD_NAME_NOT_IN_FREEE', 'CONTENT');
    assert.equal(Object.prototype.hasOwnProperty.call(plainResult.stops[0], 'hasSubCards'), false);
  });

  // ================= fx 47 =================
  test('fx 47: 補助のカードがある顧客でも B1 が普通の勘定科目名なら書き出す中身は今と同じ（S1）', () => {
    const spec = {
      amount: 1000, creditAccount: 'テストカード', debitAccount: '架空経費',
      debitTax: TAX_10, creditTax: '対象外', note: '通常の摘要'
    };
    const world = buildWorld({
      cardName: 'テストカード',
      inputRows: [{txId: 'TX-4701', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-4701', amount: 1000}]
    });
    seedCardTable({
      accountNames: ['未払金', 'テストカード', '架空経費', '架空売上'],
      candidates: ['テストカード'],
      subCards: [{kind: 'PARTNER', name: '見本カード'}]
    });
    const result = createExport(world);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(exportValuesOf(world, 2), expectedValues(spec));
    assert.deepEqual(diffIndices(exportValuesOf(world, 2), expectedValues(spec)), []);
    const after = JSON.parse(String(auditRows()[0][10]));
    assert.equal(after.cardSubKind, null);
  });

  // ================= fx 48 =================
  test('fx 48: freeeSplitCardSide_ は元の dataRows を書き換えず、表の読取は 1 回で、監査に名前を出さない', () => {
    const label = '未払金／見本カード';
    const cells = importRow({
      amount: 1000, creditAccount: label, debitAccount: '架空経費',
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    });
    const dataRows = [{importRow: 2, cells: cells.slice()}];
    const before = plain(dataRows);
    const split = call('freeeSplitCardSide_',
      [dataRows, label, {kind: 'PARTNER', name: '見本カード'}]);
    assert.deepEqual(plain(dataRows), before, '元の dataRows を書き換えている');
    assert.deepEqual(split.problems, []);
    assert.equal(split.rows.length, 1);
    assert.equal(split.rows[0].importRow, 2);
    assert.equal(split.rows[0].cells[17], '未払金');
    assert.equal(split.rows[0].cells[20], '見本カード');
    assert.notEqual(split.rows[0].cells, dataRows[0].cells);
    assert.equal(dataRows[0].cells[17], label, '元のセルが変わった');

    const spec = {
      amount: 1000, creditAccount: label, debitAccount: '架空経費',
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    };
    const world = buildWorld({
      cardName: label,
      inputRows: [{txId: 'TX-4801', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-4801', amount: 1000}]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const real = gas.context.Sheets.Spreadsheets.Values.batchGet;
    let tableReads = 0;
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      if (String(spreadsheetId) === 'master' &&
          ((request && request.ranges) || []).some((range) =>
            String(range).indexOf('freeeカード科目') >= 0)) {
        tableReads += 1;
      }
      return real.call(this, spreadsheetId, request);
    };
    gas.stubs.clearLogs();
    let result;
    try {
      result = createExport(world);
    } finally {
      gas.context.Sheets.Spreadsheets.Values.batchGet = real;
    }
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(tableReads, 1, '表の読取が 1 回でない');
    const audits = auditRows();
    assert.equal(audits.length, 1);
    const after = JSON.parse(String(audits[0][10]));
    assert.equal(after.cardSubKind, 'PARTNER');
    const auditText = JSON.stringify(plain(audits[0]));
    assert.equal(auditText.indexOf(label), -1, '監査に組の名前が出ている');
    assert.equal(auditText.indexOf('見本カード'), -1, '監査にカード名が出ている');
    const logs = gas.stubs.getLogs().join('\n');
    assert.equal(logs.indexOf(label), -1, 'ログに組の名前が出ている');
    assert.equal(logs.indexOf('見本カード'), -1, 'ログにカード名が出ている');
  });

  // ================= fx 49 =================
  test('fx 49: B1 がカード A の組で相手の科目がカード B の組なら LABEL_LEFT で作らない（M1）', () => {
    const labelA = '未払金／見本カード';
    const labelB = '未払金／別カード';
    const spec = {
      amount: 1000, creditAccount: labelA, debitAccount: labelB,
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    };
    const world = buildWorld({
      cardName: labelA,
      inputRows: [{txId: 'TX-4901', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-4901', amount: 1000}]
    });
    seedCardTable({subCards: [
      {kind: 'PARTNER', name: '見本カード'},
      {kind: 'PARTNER', name: '別カード'}
    ]});
    const before = gas.stubs.getSpreadsheetIds().slice().sort();
    const result = createExport(world);
    expectStop(result, 'CARD_SIDE_INVALID', 'CONTENT');
    assert.equal(result.created, false);
    assert.equal(result.stops[0].count, 1);
    assert.deepEqual(result.stops[0].rows, [{importRow: 2, reason: 'LABEL_LEFT'}]);
    assert.equal(gas.stubs.getDriveCreateCount(), 0, '一時ファイルを作っている');
    assert.equal(auditRows().length, 0, '監査を書いている');
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before,
      '一時ファイルが残っている');
  });

  // ================= fx 50 =================
  test('fx 50: B1 が普通の勘定科目でも相手に組の名前や登録に無い未払金／…があれば止まる（M1）', () => {
    const labelB = '未払金／見本カード';
    const unknownLabel = '未払金／知らないカード';
    const cases = [
      {name: '相手が登録済みのカード B の組', counterpart: labelB,
        mutateSide: (spec, counterpart) => { spec.debitAccount = counterpart; }},
      {name: '相手が登録に無い未払金／…', counterpart: unknownLabel,
        mutateSide: (spec, counterpart) => { spec.debitAccount = counterpart; }},
      {name: '貸方側の相手が登録済みの組', counterpart: labelB,
        mutateSide: (spec, counterpart) => { spec.debitAccount = 'テストカード';
          spec.creditAccount = counterpart; }}
    ];
    cases.forEach((item, index) => {
      const spec = {
        amount: 1000, creditAccount: 'テストカード', debitAccount: '架空経費',
        debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
      };
      item.mutateSide(spec, item.counterpart);
      const world = buildWorld({
        cardName: 'テストカード',
        inputRows: [{txId: 'TX-50' + index, expense: 1000}],
        importRows: [spec],
        txs: [{txId: 'TX-50' + index, amount: 1000}]
      });
      seedCardTable({
        accountNames: ['未払金', 'テストカード', '架空経費', '架空売上'],
        candidates: ['テストカード'],
        subCards: [{kind: 'PARTNER', name: '見本カード'}]
      });
      const before = gas.stubs.getSpreadsheetIds().slice().sort();
      const result = createExport(world);
      expectStop(result, 'CARD_SIDE_INVALID', 'CONTENT');
      assert.equal(result.created, false, item.name);
      assert.equal(result.stops[0].count, 1, item.name);
      assert.deepEqual(result.stops[0].rows,
        [{importRow: 2, reason: 'LABEL_LEFT'}], item.name);
      assert.equal(gas.stubs.getDriveCreateCount(), 0, item.name + ' で作っている');
      assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before,
        item.name + ' で一時ファイルが残っている');
    });

    const plainSpec = {
      amount: 1000, creditAccount: 'テストカード', debitAccount: labelB,
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    };
    const plainWorld = buildWorld({
      cardName: 'テストカード',
      inputRows: [{txId: 'TX-5011', expense: 1000}],
      importRows: [plainSpec],
      txs: [{txId: 'TX-5011', amount: 1000}]
    });
    seedCardTable({subCards: []});
    const plainResult = createExport(plainWorld);
    assert.equal(plainResult.ok, true,
      '補助のカードが無い顧客で止まっている: ' + JSON.stringify(plainResult));
    assert.deepEqual(exportValuesOf(plainWorld, 2), expectedValues(plainSpec));

    const parentSpec = {
      amount: 1000, creditAccount: 'テストカード', debitAccount: '未払金',
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    };
    const parentWorld = buildWorld({
      cardName: 'テストカード',
      inputRows: [{txId: 'TX-5012', expense: 1000}],
      importRows: [parentSpec],
      txs: [{txId: 'TX-5012', amount: 1000}]
    });
    seedCardTable({
      accountNames: ['未払金', 'テストカード', '架空経費'],
      candidates: ['テストカード'],
      subCards: [{kind: 'PARTNER', name: '見本カード'}]
    });
    const parentResult = createExport(parentWorld);
    assert.equal(parentResult.ok, true,
      '相手が未払金だけの行で止まっている: ' + JSON.stringify(parentResult));
    assert.deepEqual(exportValuesOf(parentWorld, 2), expectedValues(parentSpec));

    const csvLabel = '未払金／特別勘定';
    const csvSpec = {
      amount: 1000, creditAccount: 'テストカード', debitAccount: csvLabel,
      debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
    };
    const csvWorld = buildWorld({
      cardName: 'テストカード',
      inputRows: [{txId: 'TX-5013', expense: 1000}],
      importRows: [csvSpec],
      txs: [{txId: 'TX-5013', amount: 1000}]
    });
    seedCardTable({
      accountNames: ['未払金', 'テストカード', '架空経費', csvLabel],
      candidates: ['テストカード'],
      subCards: [{kind: 'PARTNER', name: '見本カード'}]
    });
    const csvResult = createExport(csvWorld);
    assert.equal(csvResult.ok, true,
      'CSV にある未払金／… の行で止まっている: ' + JSON.stringify(csvResult));
    assert.deepEqual(exportValuesOf(csvWorld, 2), expectedValues(csvSpec));
  });

  // ================= fx 51 =================
  test('fx 51: CARD_SIDE_INVALID は 1 行に 1 件で、31 行は count 31・rows 30 件', () => {
    const labelA = '未払金／見本カード';
    const spec = {
      amount: 1000, creditAccount: labelA, debitAccount: '架空経費',
      debitTax: TAX_10, creditTax: '対象外', note: labelA
    };
    const world = buildWorld({
      cardName: labelA,
      inputRows: [{txId: 'TX-5101', expense: 1000}],
      importRows: [spec],
      txs: [{txId: 'TX-5101', amount: 1000}]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const row = importRow(spec);
    row[20] = '既存取引先';
    importSheet(world).getRange(2, 1, 1, 32).setValues([row]);
    const twoProblems = createExport(world);
    expectStop(twoProblems, 'CARD_SIDE_INVALID', 'CONTENT');
    assert.equal(twoProblems.stops[0].count, 1, '1 行に 2 つ数えている');
    assert.deepEqual(twoProblems.stops[0].rows,
      [{importRow: 2, reason: 'CARD_TAG_OCCUPIED'}]);

    const labelSpec = {
      amount: 1000, creditAccount: 'テストカード', debitAccount: labelA,
      debitTax: TAX_10, creditTax: '対象外', note: labelA
    };
    const labelWorld = buildWorld({
      cardName: 'テストカード',
      inputRows: [{txId: 'TX-5102', expense: 1000}],
      importRows: [labelSpec],
      txs: [{txId: 'TX-5102', amount: 1000}]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const twoLabels = createExport(labelWorld);
    expectStop(twoLabels, 'CARD_SIDE_INVALID', 'CONTENT');
    assert.equal(twoLabels.stops[0].count, 1, '1 行に 2 つの LABEL_LEFT を数えている');
    assert.deepEqual(twoLabels.stops[0].rows,
      [{importRow: 2, reason: 'LABEL_LEFT'}]);

    const inputRows = [];
    const importRows = [];
    const txs = [];
    for (let index = 0; index < 31; index += 1) {
      const txId = 'TX-51' + String(index + 10);
      inputRows.push({txId: txId, expense: 1000});
      importRows.push({
        amount: 1000, creditAccount: 'テストカード', debitAccount: labelA,
        debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要' + index
      });
      txs.push({txId: txId, amount: 1000});
    }
    const manyWorld = buildWorld({
      cardName: 'テストカード',
      inputRows: inputRows,
      importRows: importRows,
      txs: txs
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const many = createExport(manyWorld);
    expectStop(many, 'CARD_SIDE_INVALID', 'CONTENT');
    assert.equal(many.stops[0].count, 31);
    assert.equal(many.stops[0].rows.length, 30);
    assert.deepEqual(many.stops[0].rows.map((item) => item.importRow),
      Array.from({length: 30}, (_, index) => index + 2));
    assert.ok(many.stops[0].rows.every((item) => item.reason === 'LABEL_LEFT'));
  });

  // ================= fx 52 =================
  test('fx 52: 2 つ目のカードの組の名前が D・R 以外にあれば LABEL_LEFT で作らない（L3）', () => {
    const labelA = '未払金／見本カード';
    const labelB = '未払金／別カード';
    const columns = [
      {name: '相手側の取引先', index: 6},
      {name: '摘要', index: 31}
    ];
    columns.forEach((column) => {
      const spec = {
        amount: 1000, creditAccount: labelA, debitAccount: '架空経費',
        debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
      };
      const world = buildWorld({
        cardName: labelA,
        inputRows: [{txId: 'TX-5201', expense: 1000}],
        importRows: [spec],
        txs: [{txId: 'TX-5201', amount: 1000}]
      });
      seedCardTable({subCards: [
        {kind: 'PARTNER', name: '見本カード'},
        {kind: 'PARTNER', name: '別カード'}
      ]});
      const row = importRow(spec);
      row[column.index] = labelB;
      importSheet(world).getRange(2, 1, 1, 32).setValues([row]);
      const before = gas.stubs.getSpreadsheetIds().slice().sort();
      const result = createExport(world);
      expectStop(result, 'CARD_SIDE_INVALID', 'CONTENT');
      assert.equal(result.created, false, column.name);
      assert.equal(result.stops[0].count, 1, column.name);
      assert.deepEqual(result.stops[0].rows,
        [{importRow: 2, reason: 'LABEL_LEFT'}], column.name);
      assert.equal(gas.stubs.getDriveCreateCount(), 0, column.name + ' で作っている');
      assert.equal(auditRows().length, 0, column.name + ' で監査を書いている');
      assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before,
        column.name + ' で一時ファイルが残っている');
    });
  });

  // ================= fx 53 =================
  test('fx 53: 登録に無い未払金／…・前の空白・半角は止まり、CSV の勘定科目にあるなら止まらない（L1・L3）', () => {
    const cases = [
      {name: '登録に無い未払金／… が R', creditAccount: '未払金／知らないカード',
        debitAccount: 'テストカード'},
      {name: '前に空白の付いた未払金／… が R', creditAccount: ' 未払金／知らないカード',
        debitAccount: 'テストカード'},
      {name: '半角の未払金/… が D', creditAccount: 'テストカード',
        debitAccount: '未払金/知らないカード'}
    ];
    cases.forEach((item, index) => {
      const spec = {
        amount: 1000, creditAccount: item.creditAccount, debitAccount: item.debitAccount,
        debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
      };
      const world = buildWorld({
        cardName: 'テストカード',
        inputRows: [{txId: 'TX-53' + index, expense: 1000}],
        importRows: [spec],
        txs: [{txId: 'TX-53' + index, amount: 1000}]
      });
      seedCardTable({
        accountNames: ['未払金', 'テストカード', '架空経費', '架空売上'],
        candidates: ['テストカード'],
        subCards: [{kind: 'PARTNER', name: '見本カード'}]
      });
      const before = gas.stubs.getSpreadsheetIds().slice().sort();
      const result = createExport(world);
      expectStop(result, 'CARD_SIDE_INVALID', 'CONTENT');
      assert.equal(result.created, false, item.name);
      assert.equal(result.stops[0].count, 1, item.name);
      assert.deepEqual(result.stops[0].rows,
        [{importRow: 2, reason: 'LABEL_LEFT'}], item.name);
      assert.equal(gas.stubs.getDriveCreateCount(), 0, item.name + ' で作っている');
      assert.equal(auditRows().length, 0, item.name + ' で監査を書いている');
      assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before,
        item.name + ' で一時ファイルが残っている');
    });

    const fullLabel = '未払金／特別勘定';
    const halfLabel = '未払金/特別勘定';
    [
      {name: 'CSV にある未払金／… が D', creditAccount: 'テストカード',
        debitAccount: fullLabel, account: fullLabel},
      {name: 'CSV にある半角の未払金/… が R', creditAccount: halfLabel,
        debitAccount: 'テストカード', account: halfLabel}
    ].forEach((item, index) => {
      const spec = {
        amount: 1000, creditAccount: item.creditAccount, debitAccount: item.debitAccount,
        debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'
      };
      const world = buildWorld({
        cardName: 'テストカード',
        inputRows: [{txId: 'TX-53' + (index + 10), expense: 1000}],
        importRows: [spec],
        txs: [{txId: 'TX-53' + (index + 10), amount: 1000}]
      });
      seedCardTable({
        accountNames: ['未払金', 'テストカード', '架空経費', '架空売上', item.account],
        candidates: ['テストカード'],
        subCards: [{kind: 'PARTNER', name: '見本カード'}]
      });
      const result = createExport(world);
      assert.equal(result.ok, true, item.name + ': ' + JSON.stringify(result));
      assert.deepEqual(exportValuesOf(world, 2), expectedValues(spec), item.name);
    });
  });

  // ================= fx 54 =================
  test('fx 54: 2 行目が LABEL_LEFT・3 行目が分け方の問題なら、rows は 2・3 行目の順で count 2（L3）', () => {
    const labelA = '未払金／見本カード';
    const specs = [
      {amount: 1000, creditAccount: labelA, debitAccount: '架空経費',
        debitTax: TAX_10, creditTax: '対象外', note: '架空の摘要'},
      {amount: 2000, creditAccount: labelA, debitAccount: '架空経費',
        debitTax: TAX_10, creditTax: '対象外', note: '別の摘要'}
    ];
    const world = buildWorld({
      cardName: labelA,
      inputRows: [
        {txId: 'TX-5401', expense: 1000},
        {txId: 'TX-5402', expense: 2000}
      ],
      importRows: specs,
      txs: [
        {txId: 'TX-5401', amount: 1000},
        {txId: 'TX-5402', amount: 2000}
      ]
    });
    seedCardTable({subCards: [{kind: 'PARTNER', name: '見本カード'}]});
    const row2 = importRow(specs[0]);
    row2[31] = labelA;
    const row3 = importRow(specs[1]);
    row3[20] = '既存取引先';
    importSheet(world).getRange(2, 1, 2, 32).setValues([row2, row3]);
    const before = gas.stubs.getSpreadsheetIds().slice().sort();
    const result = createExport(world);
    expectStop(result, 'CARD_SIDE_INVALID', 'CONTENT');
    assert.equal(result.created, false);
    assert.equal(result.stops[0].count, 2);
    assert.deepEqual(result.stops[0].rows, [
      {importRow: 2, reason: 'LABEL_LEFT'},
      {importRow: 3, reason: 'CARD_TAG_OCCUPIED'}
    ]);
    assert.equal(gas.stubs.getDriveCreateCount(), 0, '一時ファイルを作っている');
    assert.equal(auditRows().length, 0, '監査を書いている');
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), before,
      '一時ファイルが残っている');
  });
};
