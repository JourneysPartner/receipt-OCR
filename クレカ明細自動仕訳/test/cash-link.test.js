'use strict';

/**
 * 出納帳の印（仕様 `spec_cash_stage2.md` §4.8）の受入。`cashlink N`。
 * 値はすべて架空。本番の ID・名前・メールアドレスは書かない。
 */
module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const OWNER = 'owner@example.invalid';
  const MASTER = 'cl-master-fake';
  const TEMPLATE = 'cl-template-fake';
  const CREDIT_TEMPLATE = 'cl-credit-template';
  const CREDIT_PARENT = 'cl-credit-parent-1';
  const BOOK_FOLDER = 'cl-book-folder-1';
  const BOOK = 'cl-book-000001';
  const CUSTOMER = 'CUST-LINK-0001';
  const NAME = '架空 花子';
  const YEAR = 2026;
  const CASH_FOLDER = 'cl-folder-00001';
  const ROOT = 'cl-root-000001';
  const PERSONAL = 'cl-personal-01';
  const JOB = 'projects/fake-project/locations/asia-northeast1/jobs/fake';
  const INPUT = '入力用';
  const REQUEST = '11111111-2222-3333-4444-555555555555';
  const EXEC = JOB + '/executions/fake-exec-0001';
  const CASH_ONLY_ID = 'C001';
  const CASH_ONLY_NAME = '架空 現金だけ';
  const CASH_ONLY_CASH = 'cl-cashonly-01';
  const CASH_ONLY_ACC = 'cl-cashonly-acc';
  const CASH_ONLY_FOLDER = 'cl-cashonly-folder';

  const HEADERS = ['顧客ID', '有効', '現金フォルダID', '出納帳ID', '年度', '登録者', '登録日時',
    'requestId', 'execution', '起動日時', '状態', '結果', '終了日時'];
  const RUN_HEADERS = ['claimId', 'execution', 'requestId', 'startedAt', 'heartbeatAt', 'state',
    'summary', 'finishedAt'];
  const PROFILE_KEY = 'CUSTOMER_TEMPLATE_PROFILE_INDIVIDUAL';

  function master() { return gas.stubs.getSpreadsheet(MASTER); }
  function masterSheet() { return master().getSheetByName('顧客マスター'); }
  function auditSheet() { return master().getSheetByName('監査ログ'); }
  function cashSheet() { return master().getSheetByName('現金レシート'); }
  function props() { return gas.context.PropertiesService.getScriptProperties(); }
  function blank(length) { return Array(length).fill(''); }
  function plainCall(name, args) {
    const result = gas.call(name, args || []);
    return result === undefined ? undefined : plain(result);
  }
  function auditRows() {
    return auditSheet().getDataRange().getValues().slice(1)
      .filter((row) => row[0] !== '' && row[0] !== null && row[0] !== undefined);
  }
  function auditOf(type, reason) {
    return auditRows().filter((row) => String(row[2]) === type &&
      (reason === undefined || String(row[11]) === reason));
  }
  function cashValues() { return plain(cashSheet().getDataRange().getValues()); }
  function updateOps() { return gas.stubs.getDriveOps().filter((item) => item.op === 'updateFile'); }
  function runCalls() { return gas.stubs.getUrlFetchCalls().filter((call) => call.url.indexOf(':run') >= 0); }

  function customerRow(id, name, statementId) {
    const row = blank(45);
    row[0] = id;
    row[1] = name;
    row[2] = true;
    row[3] = statementId;
    row[5] = CREDIT_TEMPLATE;
    row[7] = INPUT;
    row[8] = '架空取引先一覧';
    row[9] = 2; row[10] = 3; row[11] = 4; row[12] = 5; row[13] = 6; row[14] = 7;
    row[15] = '1.0';
    row[29] = 1;
    row[30] = '{}';
    row[33] = 7;
    row[35] = 'INDIVIDUAL';
    row[36] = YEAR;
    return row;
  }

  function rowValues(customerId, name, overrides) {
    const row = blank(17);
    row[0] = customerId;
    row[1] = true;
    row[2] = CASH_FOLDER;
    row[3] = BOOK;
    row[4] = YEAR;
    row[5] = OWNER;
    row[6] = '2026-01-01T00:00:00+09:00';
    if (name) {
      row[13] = 'CASH_ONLY';
      row[14] = name;
      row[15] = CASH_ONLY_ACC;
      row[16] = CASH_ONLY_FOLDER;
    }
    Object.keys(overrides || {}).forEach((key) => { row[Number(key)] = overrides[key]; });
    return row;
  }

  function setup(options) {
    const opts = options || {};
    gas.stubs.reset();
    gas.stubs.createSpreadsheet(MASTER, {sheets: [{name: 'seed', values: [['seed']]}]});
    gas.stubs.setActiveSpreadsheet(MASTER);
    gas.call('setMasterSpreadsheetId', [MASTER]);
    gas.call('provisionMasterSheets');
    gas.stubs.setSpreadsheetOwner(MASTER, OWNER);
    gas.stubs.setActiveUser(OWNER);
    gas.evaluate("SETTINGS.PARALLEL_WORK_FOLDER_ID='cl-work-folder';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='';");

    gas.stubs.createSpreadsheet(TEMPLATE, {name: '架空現金雛形', sheets: [
      {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5}
    ]});
    gas.stubs.createSpreadsheet(CREDIT_TEMPLATE, {name: '架空クレカ雛形', sheets: [
      {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5}
    ]});
    gas.stubs.createFolder(CREDIT_PARENT, {name: '架空クレカ置場', fileIds: [CREDIT_TEMPLATE]});

    const bookName = opts.bookName ||
      ((opts.cashOnly ? CASH_ONLY_NAME : NAME) + '_現金出納帳_' + YEAR);
    gas.stubs.createSpreadsheet(BOOK, {name: bookName, sheets: [
      {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5},
      {name: '実行状況', values: [RUN_HEADERS], maxRows: 50, maxColumns: 10}
    ]});
    if (opts.bookMarker) gas.stubs.getSpreadsheet(BOOK).appProperties = {cashCustomerId: opts.bookMarker};
    if (opts.bookTrashed) gas.stubs.getSpreadsheet(BOOK).trashed = true;
    gas.stubs.createFolder(BOOK_FOLDER, {name: '架空出納帳置場', fileIds: [BOOK]});

    gas.stubs.createFolder(ROOT, {name: '架空共通'});
    gas.stubs.createFolder(PERSONAL, {name: '個人', parentId: ROOT});
    let customerFolder;
    let accounting;
    if (opts.cashOnly) {
      customerFolder = gas.stubs.createFolder(CASH_ONLY_FOLDER, {name: CASH_ONLY_NAME, parentId: PERSONAL});
      const year = gas.stubs.createFolder(CASH_ONLY_FOLDER + '-year', {name: '令和8年分',
        parentId: customerFolder.id});
      accounting = gas.stubs.createFolder(CASH_ONLY_ACC, {name: '経費', parentId: year.id});
      gas.stubs.createFolder(CASH_ONLY_CASH, {name: '現金使用分レシート', parentId: accounting.id});
    } else {
      customerFolder = gas.stubs.createFolder(CUSTOMER, {name: NAME});
      accounting = gas.stubs.createFolder(CUSTOMER + '-acc', {name: '経費', parentId: customerFolder});
      const statement = gas.stubs.createFolder(CUSTOMER + '-stmt', {name: 'クレカ明細',
        parentId: accounting.id});
      gas.stubs.createFolder(CASH_FOLDER, {name: '現金使用分レシート', parentId: accounting.id});
      masterSheet().getRange(2, 1, 1, 45).setValues([customerRow(CUSTOMER, NAME, statement.id)]);
    }

    const rows = (opts.cashRows || [opts.cashOnly ?
      rowValues(CASH_ONLY_ID, CASH_ONLY_NAME, {2: CASH_ONLY_CASH}) :
      rowValues(CUSTOMER)]).map((row) => {
      const padded = row.slice();
      while (padded.length < 17) padded.push('');
      return padded;
    });
    const header17 = HEADERS.concat(['区分', '顧客名', '経費フォルダID', '顧客フォルダID']);
    master().insertSheet('現金レシート', {values: [header17].concat(rows),
      maxRows: 100, maxColumns: 20});

    props().setProperty(PROFILE_KEY, JSON.stringify({
      version: 1, category: 'INDIVIDUAL', templateId: CREDIT_TEMPLATE, columns: {}
    }));
    props().setProperty('CUSTOMER_ROOT_FOLDER_ID', ROOT);
    props().setProperty('CUSTOMER_ID_SOURCE_SPREADSHEET_ID', 'cl-contract-fake');
    props().setProperty('CASH_TEMPLATE_INDIVIDUAL_ID', TEMPLATE);
    props().setProperty('CASH_CASHBOOK_FOLDER_ID', BOOK_FOLDER);
    props().setProperty('CASH_JOB_RESOURCE', JOB);
    props().setProperty('CASH_SERVICE_ACCOUNT_EMAIL', 'sa@example.invalid');
    props().setProperty('CASH_INPUT_SHEET_NAME', INPUT);

    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {runningCount: 0}}));
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetDriveOps();
    gas.stubs.resetWriteLog();
    gas.stubs.clearLogs();
    return {bookName, accounting, customerFolder};
  }

  // cashlink 1: 印が同じ
  test('cashlink 1: a matching marker starts without marking again', () => {
    setup({bookMarker: CUSTOMER});
    const result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.ok, true);
    assert.equal(auditOf('CASH_LINK_MARK').length, 0);
    assert.equal(updateOps().length, 0);
    assert.equal(runCalls().length, 1);
  });

  // cashlink 2: 印が別の顧客
  test('cashlink 2: another customer marker refuses before any audit, write or fetch', () => {
    setup({bookMarker: 'CUST-OTHER-0001'});
    const before = cashValues();
    const audits = auditRows().length;
    const result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASHBOOK_LINK_MISMATCH');
    assert.equal(auditRows().length, audits);
    assert.deepEqual(cashValues(), before);
    assert.equal(runCalls().length, 0);
    assert.equal(gas.stubs.getScriptCacheValue('CASH_RUN_V1_' + CUSTOMER), null);
  });

  // cashlink 3: ほかの行が同じ出納帳
  test('cashlink 3: another row pointing at the same cashbook refuses even with the right marker', () => {
    setup({bookMarker: CUSTOMER, cashRows: [
      rowValues(CUSTOMER),
      rowValues('CUST-LINK-0002', '', {2: 'cl-folder-00002'})
    ]});
    const result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.code, 'CASHBOOK_LINK_MISMATCH');
    assert.equal(updateOps().length, 0);
    assert.equal(runCalls().length, 0);
  });

  // cashlink 4: 印が無く名前が合う
  test('cashlink 4: an unmarked matching name audits first, updates only appProperties, then starts', () => {
    setup();
    const marks = [];
    const seq = [];
    const realUpdate = gas.context.Drive.Files.update;
    gas.context.Drive.Files.update = function(resource, fileId, media, options) {
      marks.push({resource: plain(resource), fileId: String(fileId), options: plain(options)});
      seq.push({event: 'update', marks: auditOf('CASH_LINK_MARK').length,
        starts: auditOf('CASH_RUN_START').length});
      return realUpdate.apply(this, arguments);
    };
    let result;
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      gas.context.Drive.Files.update = realUpdate;
    }
    assert.equal(result.ok, true);
    assert.equal(auditOf('CASH_LINK_MARK', 'WEBAPP').length, 1);
    assert.equal(marks.length, 1);
    assert.deepEqual(marks[0].resource, {appProperties: {cashCustomerId: CUSTOMER}});
    assert.equal(marks[0].fileId, BOOK);
    assert.equal(seq[0].marks, 1, '監査の前に印を付けている');
    assert.equal(seq[0].starts, 0, 'CASH_RUN_START の後に印を付けている');
    const audits = auditRows().map((row) => String(row[2]));
    const markIndex = audits.indexOf('CASH_LINK_MARK');
    const startIndex = audits.indexOf('CASH_RUN_START');
    assert.ok(markIndex >= 0 && startIndex > markIndex);
    assert.equal(String(gas.stubs.getSpreadsheet(BOOK).appProperties.cashCustomerId), CUSTOMER);
  });

  // cashlink 5: 名前が違う
  test('cashlink 5: an unmarked different name refuses without update or fetch', () => {
    setup({bookName: '別の名前_現金出納帳_' + YEAR});
    const result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.code, 'CASHBOOK_LINK_MISMATCH');
    assert.equal(updateOps().length, 0);
    assert.equal(runCalls().length, 0);
  });

  // cashlink 6: 印を付ける前の監査が書けない
  test('cashlink 6: a failed mark audit throws and writes no marker and no fetch', () => {
    setup();
    master().deleteSheet(auditSheet());
    let thrown = null;
    try { gas.call('startCashRun_', [CUSTOMER]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.equal(updateOps().length, 0);
    assert.equal(runCalls().length, 0);
  });

  // cashlink 7: update が投げる・読み直して印が無い
  test('cashlink 7: a failing update or a missing marker on readback is unverified', () => {
    setup();
    gas.stubs.setDriveUpdateFailures([500]);
    let result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.code, 'CASHBOOK_LINK_UNVERIFIED');
    assert.equal(runCalls().length, 0);
    assert.equal(auditOf('CASH_LINK_MARK', 'WEBAPP_FAILED').length, 1);

    setup();
    let gets = 0;
    const realGet = gas.context.Drive.Files.get;
    gas.context.Drive.Files.get = function(fileId) {
      gets += 1;
      const meta = realGet.apply(this, arguments);
      if (gets >= 2) {
        const copy = Object.assign({}, meta);
        copy.appProperties = {};
        return copy;
      }
      return meta;
    };
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      gas.context.Drive.Files.get = realGet;
    }
    assert.equal(result.code, 'CASHBOOK_LINK_UNVERIFIED');
    assert.equal(runCalls().length, 0);
    assert.equal(auditOf('CASH_LINK_MARK', 'WEBAPP_FAILED').length, 1);
  });

  // cashlink 8: ごみ箱・スプレッドシートでない・get が投げる
  test('cashlink 8: a trashed, non-sheet or unreadable cashbook is ambiguous', () => {
    setup({bookTrashed: true});
    let result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.code, 'CASHBOOK_AMBIGUOUS');
    assert.equal(runCalls().length, 0);

    setup();
    gas.stubs.getSpreadsheet(BOOK).trashed = false;
    // スプレッドシートでない出納帳
    gas.stubs.getSpreadsheet(BOOK).name = NAME + '_現金出納帳_' + YEAR;
    const realGet = gas.context.Drive.Files.get;
    gas.context.Drive.Files.get = function() {
      return {id: BOOK, name: NAME + '_現金出納帳_' + YEAR, mimeType: 'application/pdf',
        trashed: false};
    };
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      gas.context.Drive.Files.get = realGet;
    }
    assert.equal(result.code, 'CASHBOOK_AMBIGUOUS');

    setup();
    gas.context.Drive.Files.get = function() { throw new Error('denied'); };
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      gas.context.Drive.Files.get = realGet;
    }
    assert.equal(result.code, 'CASHBOOK_AMBIGUOUS');
    assert.equal(runCalls().length, 0);
  });

  // cashlink 9: RUNNING は印の確かめより前
  test('cashlink 9: a RUNNING state refuses before any Drive.Files.get', () => {
    setup({cashRows: [rowValues(CUSTOMER, '', {8: EXEC, 10: 'RUNNING'})]});
    let gets = 0;
    const realGet = gas.context.Drive.Files.get;
    gas.context.Drive.Files.get = function() { gets += 1; return realGet.apply(this, arguments); };
    let result;
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      gas.context.Drive.Files.get = realGet;
    }
    assert.equal(result.code, 'CASH_ALREADY_RUNNING');
    assert.equal(gets, 0);
    assert.equal(runCalls().length, 0);
  });

  // cashlink 10: 数えの link
  test('cashlink 10: the overview link reports four values and never updates the cashbook', () => {
    const cases = [
      [{bookMarker: CUSTOMER}, 'OK'],
      [{}, 'UNMARKED'],
      [{bookMarker: 'CUST-OTHER-0001'}, 'MISMATCH'],
      [{bookName: '別の名前_現金出納帳_' + YEAR}, 'MISMATCH'],
      [{bookTrashed: true}, 'UNREADABLE']
    ];
    cases.forEach(([opts, expected]) => {
      setup(opts);
      gas.stubs.resetDriveOps();
      const result = plainCall('cashOverview_', [CUSTOMER]);
      assert.equal(result.ok, true);
      assert.equal(result.link, expected, JSON.stringify(opts));
      assert.equal(updateOps().length, 0, '数えが印を付けている');
      assert.equal(result.cashbookUrl,
        'https://docs.google.com/spreadsheets/d/' + BOOK + '/edit');
      assert.equal(result.last.state, 'NONE');
    });

    setup({bookMarker: CUSTOMER, cashRows: [
      rowValues(CUSTOMER),
      rowValues('CUST-LINK-0002', '', {2: 'cl-folder-00002'})
    ]});
    const shared = plainCall('cashOverview_', [CUSTOMER]);
    assert.equal(shared.link, 'MISMATCH');
    assert.equal(updateOps().length, 0);
  });

  // cashlink 11: ops からの印は reason OPS
  test('cashlink 11: an ops start records the mark audit with reason OPS', () => {
    setup();
    const result = plainCall('opsStartCashRun', [CUSTOMER]);
    assert.equal(result.ok, true);
    assert.equal(auditOf('CASH_LINK_MARK', 'OPS').length, 1);
    assert.equal(auditOf('CASH_LINK_MARK', 'WEBAPP').length, 0);
  });

  // cashlink 12: 現金だけの顧客の名前は O から
  test('cashlink 12: a cash-only cashbook is named from the row O, not the master B', () => {
    setup({cashOnly: true});
    const result = plainCall('startCashRun_', [CASH_ONLY_ID]);
    assert.equal(result.ok, true);
    assert.equal(auditOf('CASH_LINK_MARK').length, 1, '名前が合わず起動できていない');
    assert.equal(updateOps().length, 1);
    assert.equal(runCalls().length, 1);
  });

  // cashlink 13: 全角空白の名前の現金だけの顧客（数えと起動が同じ名前を見る）
  test('cashlink 13: a full-width-space cash-only name agrees between overview and start', () => {
    const name = '架空　現金だけ';
    setup({cashOnly: true, bookName: name + '_現金出納帳_' + YEAR,
      cashRows: [rowValues(CASH_ONLY_ID, name, {2: CASH_ONLY_CASH})]});
    const overview = plainCall('cashOverview_', [CASH_ONLY_ID]);
    assert.equal(overview.ok, true);
    assert.equal(overview.link, 'UNMARKED');
    const started = plainCall('startCashRun_', [CASH_ONLY_ID]);
    assert.equal(started.ok, true);
    assert.equal(updateOps().length, 1);
    assert.equal(runCalls().length, 1);
  });

  // cashlink 14: 全角空白の B で付けた出納帳（数えと起動が同じ名前を見る）
  test('cashlink 14: a full-width-space master B named cashbook agrees between overview and start', () => {
    const name = '架空　花子';
    setup({bookName: name + '_現金出納帳_' + YEAR});
    masterSheet().getRange(2, 2).setValue(name);
    const overview = plainCall('cashOverview_', [CUSTOMER]);
    assert.equal(overview.link, 'UNMARKED');
    const started = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(started.ok, true);
    assert.equal(updateOps().length, 1);
    assert.equal(runCalls().length, 1);
  });

  // cashlink 15: 同じ ID が顧客マスターと現金だけの行の両方にある（D6）
  test('cashlink 15: a D6 row and its master agree on O and B', () => {
    const oName = '架空　現金だけ';
    const bName = '架空　別の顧客';
    function withD6(options) {
      setup(Object.assign({cashOnly: true,
        cashRows: [rowValues(CASH_ONLY_ID, oName, {2: CASH_ONLY_CASH})]}, options));
      const statement = gas.stubs.createFolder('cl-d6-stmt-1', {name: 'クレカ明細',
        parentId: CASH_ONLY_ACC});
      masterSheet().getRange(2, 1, 1, 45).setValues([
        customerRow(CASH_ONLY_ID, bName, statement.id)]);
    }

    // 出納帳が O の名前: 数えは UNMARKED、起動は印を付けて始める
    withD6({bookName: oName + '_現金出納帳_' + YEAR});
    const overview = plainCall('cashOverview_', [CASH_ONLY_ID]);
    assert.equal(overview.link, 'UNMARKED');
    const started = plainCall('startCashRun_', [CASH_ONLY_ID]);
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(updateOps().length, 1);
    assert.equal(runCalls().length, 1);

    // 出納帳が B の名前: 数えは MISMATCH、起動は止める（どちらも同じ名前を見る）
    withD6({bookName: bName + '_現金出納帳_' + YEAR});
    const mismatch = plainCall('cashOverview_', [CASH_ONLY_ID]);
    assert.equal(mismatch.link, 'MISMATCH');
    const refused = plainCall('startCashRun_', [CASH_ONLY_ID]);
    assert.equal(refused.code, 'CASHBOOK_LINK_MISMATCH');
    assert.equal(updateOps().length, 0);
    assert.equal(runCalls().length, 0);
  });
};
