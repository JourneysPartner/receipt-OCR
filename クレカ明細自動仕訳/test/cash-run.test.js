'use strict';

/**
 * 現金レシートの起動と状態（仕様 `spec_cash_integration.md` §6.2〜§6.4・§6.8）の受入。
 * 値はすべて架空。本番の ID・名前・メールアドレス・トークンは書かない。
 */
const fs = require('node:fs');
const path = require('node:path');

module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const OWNER = 'owner@example.invalid';
  const OTHER_USER = 'reviewer@example.invalid';
  const MASTER = 'cashrun-master-fake';
  const TEMPLATE = 'cashrun-template-fake';
  const CREDIT_TEMPLATE = 'credit-template-fake';
  const CREDIT_PARENT = 'credit-parent-fake';
  const BOOK_FOLDER = 'cashrun-bookfolder-1';
  const BOOK = 'cashrun-book-0001';
  const OUTSIDE_BOOK = 'cashrun-book-out-1';
  const SERVICE_ACCOUNT = 'sa@example.invalid';
  const JOB = 'projects/fake-proj/locations/asia-northeast1/jobs/fake-job';
  const OTHER_JOB = 'projects/other-proj/locations/asia-northeast1/jobs/other-job';
  const EXEC = JOB + '/executions/fake-exec-0001';
  const OP = 'projects/fake-proj/locations/asia-northeast1/operations/fake-op-0001';
  const OTHER_EXEC = OTHER_JOB + '/executions/fake-exec-0001';
  const OTHER_OP = 'projects/other-proj/locations/asia-northeast1/operations/fake-op-0001';
  const CUSTOMER = 'CUST-RUN-0001';
  const NAME = '架空 花子';
  const YEAR = 2026;
  const CASH_FOLDER = 'cashrun-folder-01';
  const OUTSIDE_FOLDER = 'cashrun-folder-out';
  const INPUT = '入力用';
  const REQUEST = '11111111-2222-3333-4444-555555555555';
  const OTHER_REQUEST = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const STARTED_AT = '2026-12-01T09:00:00+09:00';

  const HEADERS = ['顧客ID', '有効', '現金フォルダID', '出納帳ID', '年度', '登録者', '登録日時',
    'requestId', 'execution', '起動日時', '状態', '結果', '終了日時'];
  const RUN_HEADERS = ['claimId', 'execution', 'requestId', 'startedAt', 'heartbeatAt', 'state',
    'summary', 'finishedAt'];
  const PROFILE_KEY = 'CUSTOMER_TEMPLATE_PROFILE_INDIVIDUAL';

  let originalClock = null;

  function setClock(milliseconds) {
    if (!originalClock) originalClock = gas.evaluate('apiClockNow_');
    gas.context.apiClockNow_ = () => milliseconds;
  }
  function restoreClock() {
    if (originalClock) gas.context.apiClockNow_ = originalClock;
  }

  function master() { return gas.stubs.getSpreadsheet(MASTER); }
  function masterSheet() { return master().getSheetByName('顧客マスター'); }
  function auditSheet() { return master().getSheetByName('監査ログ'); }
  function cashSheet() { return master().getSheetByName('現金レシート'); }
  function bookSheet() { return gas.stubs.getSpreadsheet(BOOK).getSheetByName('実行状況'); }
  function props() { return gas.context.PropertiesService.getScriptProperties(); }
  function blank(length) { return Array(length).fill(''); }

  function rowValues(overrides) {
    const row = blank(13);
    row[0] = CUSTOMER;
    row[1] = true;
    row[2] = CASH_FOLDER;
    row[3] = BOOK;
    row[4] = YEAR;
    row[5] = OWNER;
    row[6] = '2026-01-01T00:00:00+09:00';
    Object.keys(overrides || {}).forEach((key) => { row[Number(key)] = overrides[key]; });
    return row;
  }

  function statusRow(overrides) {
    const row = blank(8);
    row[0] = 'claim-0001';
    row[1] = 'receipt-ocr-job-abc12:0';
    row[2] = REQUEST;
    row[3] = STARTED_AT;
    row[4] = STARTED_AT;
    row[5] = 'running';
    row[6] = '';
    row[7] = '';
    Object.keys(overrides || {}).forEach((key) => { row[Number(key)] = overrides[key]; });
    return row;
  }

  function customerRow(id, name, statementId) {
    const row = blank(45);
    row[0] = id;
    row[1] = name;
    row[2] = true;
    row[3] = statementId;
    row[5] = CREDIT_TEMPLATE;
    row[7] = INPUT;
    row[8] = '取引先一覧';
    row[9] = 2;
    row[10] = 3;
    row[11] = 4;
    row[12] = 5;
    row[13] = 6;
    row[14] = 7;
    row[15] = '1.0';
    row[29] = 1;
    row[30] = '{}';
    row[33] = 7;
    row[35] = 'INDIVIDUAL';
    row[36] = YEAR;
    return row;
  }

  function setup(options) {
    const opts = options || {};
    restoreClock();
    gas.stubs.reset();
    gas.stubs.createSpreadsheet(MASTER, {sheets: [{name: 'seed', values: [['seed']]}]});
    gas.stubs.setActiveSpreadsheet(MASTER);
    gas.call('setMasterSpreadsheetId', [MASTER]);
    gas.call('provisionMasterSheets');
    gas.stubs.setSpreadsheetOwner(MASTER, OWNER);
    gas.stubs.setActiveUser(OWNER);

    gas.stubs.createSpreadsheet(TEMPLATE, {name: '架空現金雛形', sheets: [
      {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5}
    ]});
    gas.stubs.createSpreadsheet(CREDIT_TEMPLATE, {name: '架空クレカ雛形', sheets: [
      {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5}
    ]});
    gas.stubs.createFolder(CREDIT_PARENT, {name: '架空クレカ置場', fileIds: [CREDIT_TEMPLATE]});

    const statusRows = (opts.statusRows || []).map((row) => {
      const padded = row.slice();
      while (padded.length < RUN_HEADERS.length) padded.push('');
      return padded;
    });
    gas.stubs.createSpreadsheet(BOOK, {name: NAME + '_現金出納帳_' + YEAR, sheets: [
      {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5},
      {name: '実行状況', values: [RUN_HEADERS].concat(statusRows), maxRows: 50, maxColumns: 10}
    ]});
    gas.stubs.createFolder(BOOK_FOLDER, {name: '架空出納帳置場', fileIds: [BOOK]});
    if (opts.outsideBook) {
      gas.stubs.createSpreadsheet(OUTSIDE_BOOK, {name: '置場の外の出納帳', sheets: [
        {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5}
      ]});
    }

    gas.stubs.createFolder(CUSTOMER, {name: NAME});
    const accounting = gas.stubs.createFolder(CUSTOMER + '-acc', {name: '経費',
      parentId: CUSTOMER});
    const statement = gas.stubs.createFolder(CUSTOMER + '-stmt', {name: 'クレカ明細',
      parentId: accounting.id});
    const cashFolder = gas.stubs.createFolder(CASH_FOLDER, {name: '現金使用分レシート',
      parentId: accounting.id});
    if (opts.outsideFolder) {
      gas.stubs.createFolder(OUTSIDE_FOLDER, {name: '現金の外', parentId: CUSTOMER});
    }

    masterSheet().getRange(2, 1, 1, 45).setValues([customerRow(CUSTOMER, NAME, statement.id)]);
    if (opts.cashTab !== false) {
      const rows = (opts.cashRows || [rowValues()]).map((row) => {
        const padded = row.slice();
        while (padded.length < HEADERS.length) padded.push('');
        return padded;
      });
      master().insertSheet('現金レシート', {
        values: [HEADERS].concat(rows), maxRows: 100, maxColumns: 20
      });
    }

    props().setProperty(PROFILE_KEY, JSON.stringify({
      version: 1, category: 'INDIVIDUAL', templateId: CREDIT_TEMPLATE, columns: {}
    }));
    props().setProperty('CASH_TEMPLATE_INDIVIDUAL_ID', TEMPLATE);
    props().setProperty('CASH_CASHBOOK_FOLDER_ID', BOOK_FOLDER);
    props().setProperty('CASH_JOB_RESOURCE', JOB);
    props().setProperty('CASH_SERVICE_ACCOUNT_EMAIL', SERVICE_ACCOUNT);
    props().setProperty('CASH_INPUT_SHEET_NAME', INPUT);

    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetDriveOps();
    gas.stubs.resetWriteLog();
    gas.stubs.clearLogs();
    gas.stubs.resetUrlFetch();
    return {accounting: accounting, statement: statement, cashFolder: cashFolder};
  }

  function plainCall(name, args) {
    const result = gas.call(name, args || []);
    return result === undefined ? undefined : plain(result);
  }
  function cashValues() { return plain(cashSheet().getDataRange().getValues()); }
  function auditRows() {
    return auditSheet().getDataRange().getValues().slice(1)
      .filter((row) => row[0] !== '' && row[0] !== null && row[0] !== undefined);
  }
  function auditOf(type, reason) {
    return auditRows().filter((row) => String(row[2]) === type &&
      (reason === undefined || String(row[11]) === reason));
  }
  function runCalls() {
    return gas.stubs.getUrlFetchCalls().filter((call) => call.url.indexOf(':run') >= 0);
  }
  function getCalls() {
    return gas.stubs.getUrlFetchCalls().filter((call) => call.method === 'GET');
  }
  function postCalls() {
    return gas.stubs.getUrlFetchCalls().filter((call) => call.method === 'POST');
  }
  function envOf(call) {
    const block = JSON.parse(String(call.payload)).overrides.containerOverrides[0].env;
    return plain(block);
  }
  function putCache(customerId, value) {
    gas.stubs.setScriptCacheValue('CASH_RUN_V1_' + customerId, JSON.stringify(value));
  }
  function cacheValue(customerId) {
    const raw = gas.stubs.getScriptCacheValue('CASH_RUN_V1_' + customerId);
    return raw === null ? null : JSON.parse(raw);
  }
  function setCashRows(rows) {
    const padded = rows.map((row) => {
      const copy = row.slice();
      while (copy.length < HEADERS.length) copy.push('');
      return copy;
    });
    cashSheet().getRange(2, 1, padded.length, HEADERS.length).setValues(padded);
  }
  function addMonth(id, name, fileIds) {
    return gas.stubs.createFolder(id, {name: name, parentId: CASH_FOLDER, fileIds: fileIds});
  }
  function addFile(id, name, contentType, folder) {
    gas.stubs.createFile(id, {name: name, contentType: contentType, data: 'x'});
    folder.fileIds.push(id);
  }

  // cashrun 1: 記帳中は拒む（C6）
  test('cashrun 1: a running execution refuses a new start with no row writes and no jobs.run', () => {
    setup({cashRows: [rowValues({8: EXEC, 10: 'RUNNING'})]});
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: {runningCount: 1}}));
    const before = cashValues();
    const auditBefore = auditRows().length;
    const result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_ALREADY_RUNNING');
    assert.deepEqual(cashValues(), before);
    assert.equal(auditRows().length, auditBefore);
    assert.equal(runCalls().length, 0);
    assert.equal(getCalls().length, 1);
  });

  // cashrun 2: 状態が確かめられないときも拒む（C6 fail-closed）
  test('cashrun 2: an unreadable execution state also refuses with no jobs.run', () => {
    setup({cashRows: [rowValues({8: EXEC, 10: 'RUNNING'})]});
    gas.stubs.setUrlFetchHandler(() => ({code: 500, body: {error: 'x'}}));
    const before = cashValues();
    const result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_ALREADY_RUNNING');
    assert.deepEqual(cashValues(), before);
    assert.equal(runCalls().length, 0);
  });

  // cashrun 3: STARTING の 10 分
  test('cashrun 3: STARTING refuses inside ten minutes and proceeds after it', () => {
    const now = Date.parse('2026-12-01T10:00:00+09:00');
    const world = setup({
      cashRows: [rowValues({7: REQUEST, 9: new Date(now - 60000).toISOString(),
        10: 'STARTING'})]
    });
    setClock(now);
    const refused = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'CASH_ALREADY_RUNNING');
    assert.equal(runCalls().length, 0);
    assert.equal(world.accounting.name, '経費');

    setCashRows([rowValues({7: REQUEST, 9: new Date(now - 11 * 60000).toISOString(),
      10: 'STARTING'})]);
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    const started = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(started.ok, true);
    assert.equal(started.state, 'RUNNING');
    assert.equal(runCalls().length, 1);
    const row = cashValues()[1];
    assert.equal(row[10], 'RUNNING');
    assert.equal(row[8], EXEC);
  });

  // cashrun 4: 監査が書けなければ jobs.run を呼ばない（C8）
  test('cashrun 4: a failed audit write means no row write and no jobs.run', () => {
    setup();
    master().deleteSheet(auditSheet());
    const before = cashValues();
    let thrown = null;
    try {
      gas.call('startCashRun_', [CUSTOMER]);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, 'must throw');
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 5: 送る環境変数は 6 つちょうど・行の値（C7）
  test('cashrun 5: sends exactly six environment variables from the master row', () => {
    setup();
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    const result = plainCall('webAppStartCashRun', [CUSTOMER, 'evil-folder-id',
      'evil-cashbook-id', 'evil-job']);
    assert.equal(result.ok, true);
    const calls = runCalls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://run.googleapis.com/v2/' + JOB + ':run');
    assert.deepEqual(envOf(calls[0]), [
      {name: 'RUN_MODE', value: 'prod'},
      {name: 'TARGET_SCOPE', value: 'direct'},
      {name: 'TARGET_FOLDER_ID', value: CASH_FOLDER},
      {name: 'TARGET_CASHBOOK_ID', value: BOOK},
      {name: 'TARGET_LABEL', value: CUSTOMER},
      {name: 'RUN_REQUEST_ID', value: cashValues()[1][7]}
    ]);
    assert.equal(JSON.stringify(result).indexOf(EXEC), -1);
  });

  // cashrun 6: 200 以外は START_FAILED・本文を返さない（C13）
  test('cashrun 6: a non-2xx response is START_FAILED and its body is not returned', () => {
    setup();
    gas.stubs.setUrlFetchHandler(() => ({code: 403,
      body: {error: {message: 'BODY-MARKER-SECRET'}}}));
    const result = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_START_FAILED');
    assert.equal(result.status, 403);
    assert.equal(JSON.stringify(result).indexOf('BODY-MARKER-SECRET'), -1);
    const row = cashValues()[1];
    assert.equal(row[10], 'START_FAILED');
    assert.equal(row[11], 'HTTP 403');
    assert.ok(String(row[12]).length > 0);
    assert.equal(auditOf('CASH_RUN_START', 'WEBAPP_FAILED').length, 1);
    assert.equal(runCalls().length, 1);
  });

  // cashrun 7: 記帳中の状態は Sheets を読まない（C11）
  test('cashrun 7: a cached running execution answers with zero Sheets and spreadsheet reads', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 9: STARTED_AT, 10: 'RUNNING'})]});
    putCache(CUSTOMER, {name: EXEC, requestId: REQUEST, startedAt: STARTED_AT});
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: {runningCount: 1}}));
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetDriveOps();
    const result = plainCall('cashStatus_', [CUSTOMER]);
    assert.equal(result.state, 'RUNNING');
    assert.equal(result.startedAt, STARTED_AT);
    const api = gas.stubs.getApiCallCounts();
    assert.equal(api.batchGet, 0);
    assert.equal(api.get, 0);
    assert.equal(gas.stubs.roundTrips().rangeReads, 0);
    assert.equal(gas.stubs.getDriveOps().length, 0);
  });

  // cashrun 8: 締めは 1 回
  test('cashrun 8: finalize writes once and the second call writes nothing', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 9: STARTED_AT, 10: 'RUNNING'})],
      statusRows: [statusRow({5: 'done', 6: '成功3'})]});
    const first = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(first[10], 'DONE');
    assert.equal(first[11], '成功3');
    assert.ok(String(first[12]).length > 0);
    assert.equal(cashValues()[1][10], 'DONE');
    gas.stubs.resetWriteLog();
    const second = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(second[10], 'DONE');
    assert.equal(gas.stubs.getWriteLog().length, 0);
  });

  // cashrun 9: yielded・行なし・FAILED の文
  test('cashrun 9: yielded, missing row and failed execution each get their message', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 10: 'RUNNING'})],
      statusRows: [statusRow({5: 'yielded'})]});
    const yielded = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(yielded[10], 'FAILED');
    assert.equal(yielded[11], '他の実行が記帳中でした');

    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 10: 'RUNNING'})]});
    const missing = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(missing[10], 'FAILED');
    assert.equal(missing[11], '記帳できませんでした');

    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 10: 'RUNNING'})],
      statusRows: [statusRow({5: 'done', 6: '成功1'})]});
    const failed = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'FAILED', EXEC]);
    assert.equal(failed[10], 'FAILED');
    assert.equal(failed[11], '記帳が途中で止まりました。出納帳を確かめてください');
  });

  // cashrun 10: オーナー以外は起動できない（C7）
  test('cashrun 10: a non-owner cannot start a cash run', () => {
    setup();
    gas.stubs.setActiveUser(OTHER_USER);
    assert.throws(() => gas.call('startCashRun_', [CUSTOMER]),
      (error) => error && error.name === 'AuthorizationError');
    assert.throws(() => gas.call('opsStartCashRun', [CUSTOMER]),
      (error) => error && error.name === 'AuthorizationError');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 11: タブが無いときの bootstrap（C12）
  test('cashrun 11: bootstrap without the cash tab keeps the old shape and adds cash', () => {
    setup({cashTab: false});
    const result = plainCall('webAppBootstrap');
    assert.deepEqual(Object.keys(result),
      ['actor', 'isOwner', 'customers', 'importLanes', 'maxFilesPerImport', 'version']);
    assert.equal(result.customers.length, 1);
    assert.deepEqual(Object.keys(result.customers[0]).sort(),
      ['canImport', 'cash', 'customerCategory', 'customerId', 'customerName']);
    assert.deepEqual(result.customers[0].cash, {registered: false, state: ''});
  });

  // cashrun 12: bootstrap の cash（登録済み・未登録・見出し違い）
  test('cashrun 12: bootstrap cash reports registration and state, and a bad header means false', () => {
    setup({cashRows: [rowValues({10: 'RUNNING'})]});
    let result = plainCall('webAppBootstrap');
    assert.deepEqual(result.customers[0].cash, {registered: true, state: 'RUNNING'});

    setup({cashRows: [rowValues({1: false})]});
    result = plainCall('webAppBootstrap');
    assert.deepEqual(result.customers[0].cash, {registered: false, state: ''});

    setup();
    cashSheet().getRange(1, 1).setValue('顧客');
    result = plainCall('webAppBootstrap');
    assert.deepEqual(result.customers[0].cash, {registered: false, state: ''});
  });

  // cashrun 13: 数え方（頭の印・型・ショートカット）
  test('cashrun 13: overview counts pending and excluded by type and leading marks', () => {
    const world = setup();
    const jan = addMonth('month-jan', '1月', []);
    addFile('file-ok-jpg', 'レシート1.jpg', 'image/jpeg', jan);
    addFile('file-done', '【済】レシート2.jpg', 'image/jpeg', jan);
    addFile('file-bracket', '[済] レシート3.png', 'image/png', jan);
    addFile('file-dup', '【重複】レシート4.pdf', 'application/pdf', jan);
    addFile('file-text', 'メモ.txt', 'text/plain', jan);
    const feb = addMonth('month-feb', '2月', []);
    addFile('file-pdf', 'レシート5.pdf', 'application/pdf', feb);
    addFile('file-heic', 'レシート6.heic', 'image/heic', feb);
    gas.stubs.createFile('file-shortcut', {
      name: 'レシート7.jpg', contentType: 'application/vnd.google-apps.shortcut',
      targetId: 'file-ok-jpg', targetMimeType: 'image/jpeg'});
    feb.fileIds.push('file-shortcut');
    gas.stubs.createFile('file-top', {name: '直下.png', contentType: 'image/png', data: 'x'});
    world.cashFolder.fileIds.push('file-top');

    const result = plainCall('cashOverview_', [CUSTOMER]);
    assert.equal(result.ok, true);
    assert.equal(result.tooMany, false);
    assert.equal(result.pending, 3);
    assert.equal(result.excluded, 2);
    assert.deepEqual(result.months, [
      {name: '1月', pending: 1, excluded: 1},
      {name: '2月', pending: 1, excluded: 1},
      {name: '', pending: 1, excluded: 0}
    ]);
    assert.equal(result.cashbookUrl,
      'https://docs.google.com/spreadsheets/d/' + BOOK + '/edit');
    assert.equal(result.last.state, 'NONE');
    assert.equal(JSON.stringify(result).indexOf('レシート1'), -1);
  });

  // cashrun 14: 上限（多すぎるときは数を返さない）
  test('cashrun 14: overview stops with tooMany and returns no counts past the limits', () => {
    setup();
    const jan = addMonth('month-jan', '1月', []);
    addFile('file-a', 'a.jpg', 'image/jpeg', jan);
    addFile('file-b', 'b.jpg', 'image/jpeg', jan);
    const feb = addMonth('month-feb', '2月', []);
    addFile('file-c', 'c.jpg', 'image/jpeg', feb);
    addMonth('month-mar', '3月', []);

    const folderLimit = gas.evaluate('CASH_OVERVIEW_MAX_FOLDERS_');
    const fileLimit = gas.evaluate('CASH_OVERVIEW_MAX_FILES_');
    try {
      gas.context.CASH_OVERVIEW_MAX_FOLDERS_ = 2;
      const byFolder = plainCall('cashOverview_', [CUSTOMER]);
      assert.equal(byFolder.tooMany, true);
      assert.equal(byFolder.pending, null);
      assert.equal(byFolder.excluded, null);
      assert.deepEqual(byFolder.months, []);
    } finally {
      gas.context.CASH_OVERVIEW_MAX_FOLDERS_ = folderLimit;
    }
    try {
      gas.context.CASH_OVERVIEW_MAX_FILES_ = 1;
      const byFile = plainCall('cashOverview_', [CUSTOMER]);
      assert.equal(byFile.tooMany, true);
      assert.equal(byFile.pending, null);
    } finally {
      gas.context.CASH_OVERVIEW_MAX_FILES_ = fileLimit;
    }
  });

  // cashrun 15: C と D を確かめ直す（fetch 0）
  test('cashrun 15: a bad folder or a cashbook outside the folder stops before any fetch', () => {
    setup({cashRows: [rowValues({2: OUTSIDE_FOLDER, 8: '', 10: ''})], outsideFolder: true});
    const outside = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(outside.ok, false);
    assert.equal(outside.code, 'CASH_FOLDER_OUTSIDE');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);

    setup({cashRows: [rowValues({3: OUTSIDE_BOOK, 8: '', 10: ''})], outsideBook: true});
    const badBook = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(badBook.ok, false);
    assert.equal(badBook.code, 'CASHBOOK_AMBIGUOUS');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 16: fetch は 1 回だけ（200 以外・例外・読めない返事）
  test('cashrun 16: jobs.run is sent once for a non-2xx, an exception and an unreadable body', () => {
    setup();
    gas.stubs.setUrlFetchHandler(() => ({code: 500, body: {}}));
    const failed = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'CASH_START_FAILED');
    assert.equal(runCalls().length, 1);

    setup();
    gas.stubs.setUrlFetchHandler(() => ({throw: true}));
    const thrown = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(thrown.ok, false);
    assert.equal(thrown.code, 'CASH_START_UNCONFIRMED');
    assert.equal(runCalls().length, 1);
    assert.equal(cashValues()[1][10], 'STARTING');
    assert.equal(cashValues()[1][11], '起動の返事が受け取れませんでした');

    setup();
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: 'not-json{'}));
    const unreadable = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(unreadable.ok, false);
    assert.equal(unreadable.code, 'CASH_START_UNCONFIRMED');
    assert.equal(runCalls().length, 1);
    assert.equal(cashValues()[1][10], 'STARTING');

    setup();
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: {unexpected: true}}));
    const noName = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(noName.ok, false);
    assert.equal(noName.code, 'CASH_START_UNCONFIRMED');
    assert.equal(runCalls().length, 1);
  });

  // cashrun 17: operation の名前だけ返る → RUNNING、状態で execution に書き換わる
  test('cashrun 17: an operation-only reply starts RUNNING and status rewrites it to the execution', () => {
    setup();
    gas.stubs.setUrlFetchHandler((request) => {
      if (request.method === 'POST') return {code: 200, body: {name: OP}};
      if (request.url === 'https://run.googleapis.com/v2/' + OP) {
        return {code: 200, body: {metadata: {name: EXEC}}};
      }
      return {code: 200, body: {conditions: [{type: 'Completed', state: 'CONDITION_SUCCEEDED'}],
        completionTime: '2026-12-01T09:30:00Z', taskCount: 1, succeededCount: 1}};
    });
    const started = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(started.ok, true);
    assert.equal(started.state, 'RUNNING');
    assert.equal(cashValues()[1][8], OP);
    const requestId = cashValues()[1][7];
    assert.deepEqual(cacheValue(CUSTOMER), {name: OP, requestId: requestId,
      startedAt: started.startedAt});

    // 「実行状況」に done を足してから状態を聞く。
    bookSheet().getRange(2, 1, 1, RUN_HEADERS.length)
      .setValues([statusRow({2: requestId, 5: 'done', 6: '成功2'})]);
    const status = plainCall('cashStatus_', [CUSTOMER]);
    assert.equal(status.state, 'DONE');
    assert.equal(status.summary, '成功2');
    assert.equal(cashValues()[1][8], EXEC);
    assert.equal(cacheValue(CUSTOMER), null);
  });

  // cashrun 18: 別のジョブ・別のプロジェクトの名前は API を呼ばず UNKNOWN
  test('cashrun 18: names of another job or project are UNKNOWN without any API call', () => {
    setup();
    const otherJob = plainCall('cashExecutionState_', [OTHER_EXEC, JOB]);
    assert.equal(otherJob.state, 'UNKNOWN');
    assert.equal(otherJob.executionName, '');
    const otherProject = plainCall('cashExecutionState_', [OTHER_OP, JOB]);
    assert.equal(otherProject.state, 'UNKNOWN');
    const malformed = plainCall('cashExecutionState_', ['projects/x/executions/y', JOB]);
    assert.equal(malformed.state, 'UNKNOWN');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 19: Completed が無く completionTime だけの 2 通り
  test('cashrun 19: completionTime alone decides succeeded or failed by the task counts', () => {
    const succeeded = plainCall('cashExecutionStateFromBody_', [{
      completionTime: '2026-12-01T09:30:00Z', taskCount: 1, succeededCount: 1
    }]);
    assert.equal(succeeded, 'SUCCEEDED');
    const failed = plainCall('cashExecutionStateFromBody_', [{
      completionTime: '2026-12-01T09:30:00Z', taskCount: 2, succeededCount: 1
    }]);
    assert.equal(failed, 'FAILED');
    const cancelled = plainCall('cashExecutionStateFromBody_', [{
      conditions: [{type: 'Completed', state: 'CONDITION_FAILED', executionReason: 'CANCELLED'}]
    }]);
    assert.equal(cancelled, 'FAILED');
  });

  // cashrun 20: runningCount 0 だけでは終わりにしない
  test('cashrun 20: a zero running count alone is still RUNNING', () => {
    const running = plainCall('cashExecutionStateFromBody_', [{
      runningCount: 0, reconciling: false, taskCount: 1
    }]);
    assert.equal(running, 'RUNNING');
    assert.equal(plainCall('cashExecutionStateFromBody_', [{}]), 'RUNNING');
  });

  // cashrun 21: 締めの細部（いちばん下・見出し違い・H 違い）
  test('cashrun 21: finalize uses the last matching row, ignores a bad header and another request', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 10: 'RUNNING'})],
      statusRows: [
        statusRow({5: 'yielded', 6: '前の行'}),
        statusRow({5: 'done', 6: '後の行'})
      ]});
    const last = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(last[10], 'DONE');
    assert.equal(last[11], '後の行');

    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 10: 'RUNNING'})],
      statusRows: [statusRow({5: 'done', 6: '成功1'})]});
    bookSheet().getRange(1, 1).setValue('claim');
    const badHeader = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(badHeader[10], 'FAILED');
    assert.equal(badHeader[11], '記帳できませんでした');

    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 10: 'RUNNING'})],
      statusRows: [statusRow({5: 'done', 6: '成功1'})]});
    const before = cashValues();
    const other = plainCall('cashFinalizeLocked_', [CUSTOMER, OTHER_REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(other[10], 'RUNNING');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getWriteLog().length, 0);
  });

  // cashrun 22: STARTING 10 分過ぎの 4 通り
  test('cashrun 22: finalize of a stale STARTING covers done, running, a bad name and no row', () => {
    setup({cashRows: [rowValues({7: REQUEST, 9: STARTED_AT, 10: 'STARTING'})],
      statusRows: [statusRow({5: 'done', 6: '完了（対象なし）'})]});
    const done = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', '']);
    assert.equal(done[10], 'DONE');
    assert.equal(done[11], '完了（対象なし）');

    setup({cashRows: [rowValues({7: REQUEST, 9: STARTED_AT, 10: 'STARTING'})],
      statusRows: [statusRow({1: 'receipt-ocr-job-zzz99:3', 5: 'running'})]});
    const running = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', '']);
    assert.equal(running[10], 'RUNNING');
    assert.equal(running[8], JOB + '/executions/receipt-ocr-job-zzz99');
    assert.equal(running[12], '');

    setup({cashRows: [rowValues({7: REQUEST, 9: STARTED_AT, 10: 'STARTING'})],
      statusRows: [statusRow({1: 'Bad_Name:0', 5: 'running'})]});
    const badName = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', '']);
    assert.equal(badName[10], 'START_FAILED');
    assert.equal(badName[11], '起動を確かめられませんでした');

    setup({cashRows: [rowValues({7: REQUEST, 9: STARTED_AT, 10: 'STARTING'})]});
    const noRow = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', '']);
    assert.equal(noRow[10], 'START_FAILED');
    assert.equal(noRow[11], '起動を確かめられませんでした');
  });

  // cashrun 23: キャッシュが投げても起動と状態は動く
  test('cashrun 23: a broken cache does not stop the start or the status', () => {
    setup();
    gas.stubs.setScriptCacheFailures({
      getScriptCache: ['denied', 'denied', 'denied', 'denied'],
      get: ['denied', 'denied'], put: ['denied'], remove: ['denied']
    });
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    const started = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(started.ok, true);
    const status = plainCall('cashStatus_', [CUSTOMER]);
    assert.equal(status.state, 'RUNNING');
  });

  // cashrun 24: C13（トークン・本文・ID を出さない）
  test('cashrun 24: token, API body, execution name and ids never leave the call', () => {
    setup();
    const token = gas.stubs.getFakeOAuthToken();
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: {
      metadata: {name: EXEC}, marker: 'BODY-MARKER-SECRET'
    }}));
    const result = plainCall('webAppStartCashRun', [CUSTOMER]);
    const status = plainCall('webAppCashStatus', [CUSTOMER]);
    const overview = plainCall('webAppCashOverview', [CUSTOMER]);
    const callText = JSON.stringify(result) + JSON.stringify(status);
    const secrets = [token, 'BODY-MARKER-SECRET', EXEC, CASH_FOLDER, BOOK, JOB];
    secrets.forEach((secret) => {
      assert.equal(callText.indexOf(secret), -1, secret);
    });
    // 出納帳へのリンク（§6.8 の 10）だけは出納帳の ID を含む（利用者が開く URL）。
    assert.equal(overview.cashbookUrl,
      'https://docs.google.com/spreadsheets/d/' + BOOK + '/edit');
    const overviewText = JSON.stringify(overview);
    [token, 'BODY-MARKER-SECRET', EXEC, CASH_FOLDER, JOB].forEach((secret) => {
      assert.equal(overviewText.indexOf(secret), -1, secret);
    });
    const logs = gas.stubs.getLogs().join('\n');
    secrets.forEach((secret) => {
      assert.equal(logs.indexOf(secret), -1, secret);
    });
    const audit = JSON.stringify(auditRows());
    secrets.forEach((secret) => {
      assert.equal(audit.indexOf(secret), -1, secret);
    });
    assert.ok(audit.indexOf(CUSTOMER) >= 0);
  });

  // cashrun 25: 顧客 ID が型に当たらないとき TARGET_LABEL は空
  test('cashrun 25: an unshaped customer id sends an empty TARGET_LABEL', () => {
    const env = plainCall('cashRunEnv_', ['CUST.RUN.1', CASH_FOLDER, BOOK, REQUEST]);
    assert.equal(env.length, 6);
    assert.equal(env[4].name, 'TARGET_LABEL');
    assert.equal(env[4].value, '');
    const normal = plainCall('cashRunEnv_', [CUSTOMER, CASH_FOLDER, BOOK, REQUEST]);
    assert.equal(normal[4].value, CUSTOMER);
    assert.equal(plainCall('cashRunEnv_', ['x'.repeat(41), CASH_FOLDER, BOOK, REQUEST])[4].value,
      '');
  });

  // cashrun 26: 入口 5 つの認可
  test('cashrun 26: every cash entry rejects a user without the right role or customer', () => {
    setup();
    gas.stubs.setActiveUser(OTHER_USER);
    const denied = [
      () => gas.call('webAppStartCashRun', [CUSTOMER]),
      () => gas.call('webAppRegisterCashReceipts', [{customerId: CUSTOMER,
        cashFolderId: CASH_FOLDER}]),
      () => gas.call('webAppCashRegistrationInspect', [CUSTOMER]),
      () => gas.call('webAppCashStatus', [CUSTOMER]),
      () => gas.call('webAppCashOverview', [CUSTOMER]),
      () => gas.call('opsStartCashRun', [CUSTOMER])
    ];
    denied.forEach((call) => {
      assert.throws(call, (error) => error && error.name === 'AuthorizationError');
    });
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);

    gas.stubs.setActiveUser(OWNER);
    const status = plainCall('webAppCashStatus', [CUSTOMER]);
    assert.equal(status.state, 'NONE');
    const overview = plainCall('webAppCashOverview', [CUSTOMER]);
    assert.equal(overview.ok, true);
  });

  // cashrun 27: appsscript.json のスコープ
  test('cashrun 27: the manifest keeps the five scopes and appends the two new ones', () => {
    const manifest = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, '..', 'src', 'appsscript.json'), 'utf8'));
    assert.deepEqual(manifest.oauthScopes, [
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/drive',
      'https://www.googleapis.com/auth/script.scriptapp',
      'https://www.googleapis.com/auth/script.send_mail',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/script.external_request',
      'https://www.googleapis.com/auth/cloud-platform'
    ]);
  });

  // cashrun 28: cashRunApi_ の形（トークン・本文・ログ）
  test('cashrun 28: the API helper uses a bearer token and hides the body in logs', () => {
    setup();
    const token = gas.stubs.getFakeOAuthToken();
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: {ok: true}}));
    const response = plainCall('cashRunApi_', ['post', 'projects/fake/x:run', {a: 1}]);
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, {ok: true});
    const call = gas.stubs.getUrlFetchCalls()[0];
    assert.equal(call.url, 'https://run.googleapis.com/v2/projects/fake/x:run');
    assert.equal(call.method, 'POST');
    assert.equal(call.contentType, 'application/json');
    assert.equal(call.muteHttpExceptions, true);
    assert.equal(call.headers.Authorization, 'Bearer ' + token);
    assert.equal(call.payload, '{"a":1}');
    assert.equal(gas.stubs.getLogs().length, 0);

    gas.stubs.setUrlFetchHandler(() => ({throw: true}));
    const failed = plainCall('cashRunApi_', ['get', 'projects/fake/x', null]);
    assert.deepEqual(failed, {status: 0, json: null});
    assert.equal(gas.stubs.getLogs().length, 0);
  });

  // cashrun 29: execution の名前の取り方
  test('cashrun 29: execution names come from metadata then response and must match the job', () => {
    const metadata = plainCall('cashExecutionNameFrom_', [{metadata: {name: EXEC}}, JOB]);
    assert.equal(metadata, EXEC);
    const response = plainCall('cashExecutionNameFrom_', [{response: {name: EXEC}}, JOB]);
    assert.equal(response, EXEC);
    const first = plainCall('cashExecutionNameFrom_', [{
      metadata: {name: 'projects/x/y'}, response: {name: EXEC}
    }, JOB]);
    assert.equal(first, EXEC);
    assert.equal(plainCall('cashExecutionNameFrom_', [{metadata: {name: OTHER_EXEC}}, JOB], JOB),
      '');
    assert.equal(plainCall('cashExecutionNameFrom_', [{metadata: {name: EXEC}}, OTHER_JOB]), '');
    assert.equal(plainCall('cashExecutionNameFrom_', [null, JOB]), '');
  });

  // cashrun 30: キャッシュの無い状態（DONE は API を呼ばない）
  test('cashrun 30: a row already DONE is returned without any API call', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 9: STARTED_AT, 10: 'DONE',
      11: '成功9', 12: '2026-12-01T09:30:00+09:00'})]});
    const result = plainCall('cashStatus_', [CUSTOMER]);
    assert.equal(result.state, 'DONE');
    assert.equal(result.summary, '成功9');
    assert.equal(result.startedAt, STARTED_AT);
    assert.equal(result.finishedAt, '2026-12-01T09:30:00+09:00');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 31: ops の入口
  test('cashrun 31: ops entries return the job probe and the run shape without names', () => {
    setup({cashRows: [rowValues({8: EXEC, 10: 'RUNNING'})]});
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: {
      template: {template: {containers: [{}, {}]}}
    }}));
    const probe = plainCall('opsCashJobProbe');
    assert.deepEqual(probe, {status: 200, containers: 2});
    const shape = plainCall('opsCashLastRunShape', [CUSTOMER]);
    assert.deepEqual(shape, {registered: true, kind: 'EXECUTION', state: 'RUNNING'});
    assert.equal(JSON.stringify(shape).indexOf(EXEC), -1);
    const status = plainCall('opsCashStatus', [CUSTOMER]);
    assert.equal(status.state, 'RUNNING');
  });

  // cashrun 32: 登録の下調べ（READY）
  test('cashrun 32: the registration inspect returns the folder and cashbook name', () => {
    setup();
    const result = plainCall('webAppCashRegistrationInspect', [CUSTOMER, '']);
    assert.equal(result.status, 'READY');
    assert.equal(result.cashFolderId, CASH_FOLDER);
    assert.equal(result.name, '現金使用分レシート');
    assert.equal(result.cashbookName, NAME + '_現金出納帳_' + YEAR);
    assert.equal(result.alreadyRegistered, true);
    assert.equal(result.monthFolders.length, 0);
  });

  // cashrun 33: 締めは終わったと分かった実行にだけ書く（§6.9 の 1・S15）
  test('cashrun 33: finalize never writes a RUNNING row on UNKNOWN or RUNNING', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 10: 'RUNNING'})],
      statusRows: [statusRow({5: 'done', 6: '成功1'})]});
    const before = cashValues();
    const unknown = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', EXEC]);
    assert.equal(unknown[10], 'RUNNING');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getWriteLog().length, 0);

    const stillRunning = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'RUNNING', EXEC]);
    assert.equal(stillRunning[10], 'RUNNING');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getWriteLog().length, 0);
  });

  // cashrun 34: STARTING を running で 2 回締めても RUNNING のまま（§6.9 の 10(a)）
  test('cashrun 34: a second UNKNOWN finalize keeps the lifted RUNNING row', () => {
    setup({cashRows: [rowValues({7: REQUEST, 9: STARTED_AT, 10: 'STARTING'})],
      statusRows: [statusRow({1: 'receipt-ocr-job-abc12:0', 5: 'running'})]});
    const first = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', '']);
    assert.equal(first[10], 'RUNNING');
    assert.equal(first[8], JOB + '/executions/receipt-ocr-job-abc12');
    gas.stubs.resetWriteLog();
    const second = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', '']);
    assert.equal(second[10], 'RUNNING');
    assert.equal(cashValues()[1][10], 'RUNNING');
    assert.equal(gas.stubs.getWriteLog().length, 0);
  });

  // cashrun 35: 知らない K は起動を拒む（§6.9 の 5・S17）
  test('cashrun 35: an unknown K refuses the start with no fetch and no writes', () => {
    ['running', 'PAUSED', 'UNKNOWN'].forEach((state) => {
      setup({cashRows: [rowValues({7: REQUEST, 9: STARTED_AT, 10: state})]});
      const before = cashValues();
      const result = plainCall('startCashRun_', [CUSTOMER]);
      assert.equal(result.ok, false, state);
      assert.equal(result.code, 'CASH_ALREADY_RUNNING', state);
      assert.deepEqual(cashValues(), before, state);
      assert.equal(gas.stubs.getUrlFetchCalls().length, 0, state);
    });
  });

  // cashrun 36: 10 分を過ぎた STARTING は先に締める（§6.9 の 2・10(i)・S16）
  test('cashrun 36: an expired STARTING finalizes before the start in three ways', () => {
    const now = Date.parse('2026-12-01T10:00:00+09:00');
    const stale = new Date(now - 11 * 60000).toISOString();

    // (1) まだ動いている → 譲る。起動の書き込みも fetch もしない。
    setup({cashRows: [rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})],
      statusRows: [statusRow({5: 'running'})]});
    setClock(now);
    const refused = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'CASH_ALREADY_RUNNING');
    assert.equal(runCalls().length, 0);
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
    assert.equal(cashValues()[1][7], REQUEST, 'no new request id was written');
    assert.equal(cashValues()[1][10], 'RUNNING');
    assert.equal(auditOf('CASH_RUN_START').length, 0);

    // (2) done → DONE に締めてから起動する。
    setup({cashRows: [rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})],
      statusRows: [statusRow({5: 'done', 6: '成功2'})]});
    setClock(now);
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    const done = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(done.ok, true);
    assert.equal(runCalls().length, 1);
    assert.equal(cashValues()[1][10], 'RUNNING');
    assert.notEqual(cashValues()[1][7], REQUEST);

    // (3) 行なし → START_FAILED に締めてから起動する。
    setup({cashRows: [rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})]});
    setClock(now);
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    const noRow = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(noRow.ok, true);
    assert.equal(runCalls().length, 1);
    assert.equal(cashValues()[1][10], 'RUNNING');
  });

  // cashrun 37: 入口を通してもキャッシュの状態は Sheets API を読まない（§6.9 の 3・10(c)）
  test('cashrun 37: the status entry reads no Sheets and answers UNKNOWN from the cache', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 9: STARTED_AT, 10: 'RUNNING'})]});
    putCache(CUSTOMER, {name: EXEC, requestId: REQUEST, startedAt: STARTED_AT});
    gas.stubs.setUrlFetchHandler(() => ({code: 200, body: {runningCount: 1}}));
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();

    let result = plainCall('webAppCashStatus', [CUSTOMER]);
    assert.equal(result.state, 'RUNNING');
    let api = gas.stubs.getApiCallCounts();
    assert.equal(api.get, 0);
    assert.equal(api.batchGet, 0);
    assert.equal(gas.stubs.roundTrips().rangeReads, 0);

    gas.stubs.setUrlFetchHandler(() => ({code: 500, body: {}}));
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    result = plainCall('webAppCashStatus', [CUSTOMER]);
    assert.equal(result.state, 'UNKNOWN');
    api = gas.stubs.getApiCallCounts();
    assert.equal(api.get, 0);
    assert.equal(api.batchGet, 0);
    assert.equal(gas.stubs.roundTrips().rangeReads, 0);
  });

  // cashrun 38: STARTING の読み返しが合わなければ fetch しない（§6.9 の 10(d)）
  test('cashrun 38: a mismatched STARTING readback stops before jobs.run', () => {
    setup();
    const values = gas.context.Sheets.Spreadsheets.Values;
    const realGet = values.get;
    values.get = function(spreadsheetId, a1, options) {
      if (String(a1).indexOf('!H2:K2') >= 0) {
        return {values: [['wrong-request-id', '', '', '']]};
      }
      return realGet.apply(this, arguments);
    };
    let result;
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      values.get = realGet;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'WRITE_VERIFY_FAILED');
    assert.equal(runCalls().length, 0);
    assert.equal(cashValues()[1][10], 'STARTING');
  });

  // cashrun 39: jobs.run の後の I・K が書けなくても ok:true・行は STARTING（§6.9 の 10(e)）
  test('cashrun 39: a failed RUNNING write keeps the row STARTING and the cache', () => {
    setup();
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    gas.stubs.onValuesUpdate((body, spreadsheetId, a1) => {
      if (String(a1).indexOf('!I2:K2') >= 0) throw new Error('write denied');
    });
    let result;
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      gas.stubs.onValuesUpdate(null);
    }
    assert.equal(result.ok, true);
    assert.equal(result.state, 'RUNNING');
    assert.equal(runCalls().length, 1);
    assert.equal(cashValues()[1][10], 'STARTING');
    const cached = cacheValue(CUSTOMER);
    assert.ok(cached);
    assert.equal(cached.name, EXEC);
  });

  // cashrun 40: requestId の型が外れたら書かず fetch しない（§6.9 の 10(f)）
  test('cashrun 40: an unshaped request id writes nothing and calls no job', () => {
    setup();
    const original = gas.context.CASH_RUN_REQUEST_ID_PATTERN_;
    gas.context.CASH_RUN_REQUEST_ID_PATTERN_ = /^never-match-this$/;
    const before = cashValues();
    let result;
    try {
      result = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      gas.context.CASH_RUN_REQUEST_ID_PATTERN_ = original;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_START_FAILED');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 41: 担当のレビュー担当者でもオーナーでなければ起動できない（§6.9 の 10(g)）
  test('cashrun 41: an assigned reviewer who is not the owner cannot start', () => {
    setup();
    masterSheet().getRange(2, 17).setValue(OTHER_USER);
    gas.stubs.setActiveUser(OTHER_USER);
    assert.throws(() => gas.call('webAppStartCashRun', [CUSTOMER]),
      (error) => error && error.name === 'AuthorizationError');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 42: `..`・`?` を含む名前は API を呼ばず UNKNOWN（§6.9 の 6・10(j)）
  test('cashrun 42: names with two dots or a query are UNKNOWN without any API call', () => {
    setup();
    const names = [
      JOB + '/executions/..',
      JOB + '/executions/abc?x',
      'projects/fake-proj/locations/asia-northeast1/operations/..',
      'projects/fake-proj/locations/asia-northeast1/operations/abc?x'
    ];
    names.forEach((name) => {
      const result = plainCall('cashExecutionState_', [name, JOB]);
      assert.equal(result.state, 'UNKNOWN', name);
      assert.equal(result.executionName, '', name);
    });
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
  });

  // cashrun 43: bootstrap の鍵は正規化した小文字、2 行なら未登録（§6.9 の 8）
  test('cashrun 43: bootstrap normalizes the key and hides a duplicated customer', () => {
    setup({cashRows: [rowValues({0: 'ＣＵＳＴ-ＲＵＮ-０００１', 10: 'RUNNING'})]});
    let result = plainCall('webAppBootstrap');
    assert.deepEqual(result.customers[0].cash, {registered: true, state: 'RUNNING'});

    setup({cashRows: [rowValues({10: 'RUNNING'}), rowValues({10: 'DONE'})]});
    result = plainCall('webAppBootstrap');
    assert.deepEqual(result.customers[0].cash, {registered: false, state: ''});
  });

  // cashrun 44: 起動が失敗しても前の実行のキャッシュは残らない（§6.10 の 1・3・S18）
  test('cashrun 44: a failed or unconfirmed start leaves no earlier cache and reads nothing', () => {
    setup({cashRows: [rowValues({7: OTHER_REQUEST, 9: STARTED_AT, 10: ''})]});
    putCache(CUSTOMER, {name: EXEC, requestId: REQUEST, startedAt: STARTED_AT});
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 500, body: {}} :
      {code: 200, body: {conditions: [{type: 'Completed', state: 'CONDITION_SUCCEEDED'}],
        completionTime: '2026-12-01T09:30:00Z', taskCount: 1, succeededCount: 1}}));
    const failed = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'CASH_START_FAILED');
    assert.equal(runCalls().length, 1);
    assert.equal(cacheValue(CUSTOMER), null, 'the earlier execution was forgotten');

    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.getScriptLock().reset();
    const status = plainCall('cashStatus_', [CUSTOMER]);
    assert.equal(status.state, 'START_FAILED');
    const api = gas.stubs.getApiCallCounts();
    assert.equal(api.batchGet, 0);
    assert.equal(api.get, 0);
    assert.equal(gas.stubs.getScriptLock().tryCount, 0);
    assert.equal(getCalls().length, 0, 'no execution is asked about');

    setup({cashRows: [rowValues({7: OTHER_REQUEST, 9: STARTED_AT, 10: ''})]});
    putCache(CUSTOMER, {name: EXEC, requestId: REQUEST, startedAt: STARTED_AT});
    gas.stubs.setUrlFetchHandler(() => ({throw: true}));
    const unconfirmed = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(unconfirmed.ok, false);
    assert.equal(unconfirmed.code, 'CASH_START_UNCONFIRMED');
    assert.equal(runCalls().length, 1);
    assert.equal(cacheValue(CUSTOMER), null);

    // キャッシュの削除が投げても、起動の結果は変えない（§6.10 の 1）。
    setup();
    gas.stubs.setScriptCacheFailures({remove: ['denied']});
    gas.stubs.setUrlFetchHandler(() => ({code: 500, body: {}}));
    const swallowed = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(swallowed.ok, false);
    assert.equal(swallowed.code, 'CASH_START_FAILED');
  });

  // cashrun 45: 起動が通ればキャッシュは新しい実行に入れ替わる（§6.10 の 1）
  test('cashrun 45: a successful start replaces the earlier cache with the new run', () => {
    setup({cashRows: [rowValues({7: OTHER_REQUEST, 9: STARTED_AT, 10: ''})]});
    putCache(CUSTOMER, {name: EXEC, requestId: REQUEST, startedAt: STARTED_AT});
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    const started = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(started.ok, true);
    const cached = cacheValue(CUSTOMER);
    assert.ok(cached);
    assert.equal(cached.name, EXEC);
    assert.notEqual(cached.requestId, REQUEST);
    assert.equal(cached.requestId, cashValues()[1][7]);
  });

  // cashrun 46: 「実行状況」が読めないと 10 分過ぎの STARTING を締めない（§6.10 の 2）
  test('cashrun 46: an unreadable status tab refuses an expired STARTING start', () => {
    const now = Date.parse('2026-12-01T10:00:00+09:00');
    const stale = new Date(now - 11 * 60000).toISOString();
    setup({cashRows: [rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})],
      statusRows: [statusRow({5: 'done', 6: '成功1'})]});
    setClock(now);
    const values = gas.context.Sheets.Spreadsheets.Values;
    const realGet = values.get;
    values.get = function(spreadsheetId, a1) {
      if (String(a1).indexOf('実行状況') >= 0) throw new Error('read denied');
      return realGet.apply(this, arguments);
    };
    const before = cashValues();
    let refused;
    try {
      refused = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      values.get = realGet;
    }
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'CASH_ALREADY_RUNNING');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getWriteLog().length, 0);
    assert.equal(runCalls().length, 0);
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
    restoreClock();
  });

  // cashrun 47: 「実行状況」が読めない間は締めず、読めた次の回に締める（§6.10 の 2）
  test('cashrun 47: an unreadable status tab pauses a RUNNING close until the next call', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 9: STARTED_AT, 10: 'RUNNING'})],
      statusRows: [statusRow({5: 'done', 6: '成功1'})]});
    const values = gas.context.Sheets.Spreadsheets.Values;
    const realGet = values.get;
    values.get = function(spreadsheetId, a1) {
      if (String(a1).indexOf('実行状況') >= 0) throw new Error('read denied');
      return realGet.apply(this, arguments);
    };
    const before = cashValues();
    let paused;
    try {
      paused = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    } finally {
      values.get = realGet;
    }
    assert.equal(paused[10], 'RUNNING');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getWriteLog().length, 0);

    const closed = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(closed[10], 'DONE');
    assert.equal(closed[11], '成功1');

    // 出納帳が開けないときも書かない（fail-closed）。
    setup({cashRows: [rowValues({3: 'cashrun-book-missing', 7: REQUEST, 8: EXEC,
      9: STARTED_AT, 10: 'RUNNING'})]});
    const unopenableBefore = cashValues();
    const unopenable = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'SUCCEEDED', EXEC]);
    assert.equal(unopenable[10], 'RUNNING');
    assert.deepEqual(cashValues(), unopenableBefore);
    assert.equal(gas.stubs.getWriteLog().length, 0);
  });

  // cashrun 48: 実行が FAILED なら「実行状況」が読めなくても締める（§6.10 の 2）
  test('cashrun 48: a failed execution settles even when the status tab cannot be read', () => {
    setup({cashRows: [rowValues({7: REQUEST, 8: EXEC, 9: STARTED_AT, 10: 'RUNNING'})]});
    const values = gas.context.Sheets.Spreadsheets.Values;
    const realGet = values.get;
    values.get = function(spreadsheetId, a1) {
      if (String(a1).indexOf('実行状況') >= 0) throw new Error('read denied');
      return realGet.apply(this, arguments);
    };
    let failed;
    try {
      failed = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'FAILED', EXEC]);
    } finally {
      values.get = realGet;
    }
    assert.equal(failed[10], 'FAILED');
    assert.equal(failed[11], '記帳が途中で止まりました。出納帳を確かめてください');
    assert.equal(cashValues()[1][10], 'FAILED');

    setup({cashRows: [rowValues({3: 'cashrun-book-missing', 7: REQUEST, 8: EXEC,
      9: STARTED_AT, 10: 'RUNNING'})]});
    const unopenable = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'FAILED', EXEC]);
    assert.equal(unopenable[10], 'FAILED');
    assert.equal(cashValues()[1][10], 'FAILED');
  });

  // cashrun 49: タブの無い出納帳は「行なし」で、締めて起動できる（§6.10 の 2・3）
  test('cashrun 49: a cashbook without the status tab closes a stale STARTING and starts', () => {
    const now = Date.parse('2026-12-01T10:00:00+09:00');
    const stale = new Date(now - 11 * 60000).toISOString();
    setup({cashRows: [rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})]});
    setClock(now);
    gas.stubs.getSpreadsheet(BOOK).deleteSheet(bookSheet());
    gas.stubs.resetApiCallCounts();
    const closed = plainCall('cashFinalizeLocked_', [CUSTOMER, REQUEST, 'UNKNOWN', '']);
    assert.equal(closed[10], 'START_FAILED');
    assert.equal(closed[11], '起動を確かめられませんでした');
    // 出納帳の A:M と K の読み返しだけ。タブの有無は Sheets API で見ない。
    assert.equal(gas.stubs.getApiCallCounts().batchGet, 2);

    setCashRows([rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})]);
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: EXEC}}} : {code: 200, body: {}}));
    const started = plainCall('startCashRun_', [CUSTOMER]);
    assert.equal(started.ok, true);
    assert.equal(runCalls().length, 1);
    assert.equal(cashValues()[1][10], 'RUNNING');
    restoreClock();
  });

  // cashrun 50: 起動の中の締めが投げる・null を返す → 拒む（§6.9 の 2・§6.10 の 2）
  test('cashrun 50: a throwing or empty finalize inside a start refuses without writes', () => {
    const now = Date.parse('2026-12-01T10:00:00+09:00');
    const stale = new Date(now - 11 * 60000).toISOString();
    const values = gas.context.Sheets.Spreadsheets.Values;
    const realGet = values.get;
    let reads = 0;

    setup({cashRows: [rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})],
      statusRows: [statusRow({5: 'done', 6: '成功1'})]});
    setClock(now);
    values.get = function(spreadsheetId, a1) {
      if (String(a1).indexOf('現金レシート') >= 0) {
        reads += 1;
        if (reads >= 2) throw new Error('read denied');
      }
      return realGet.apply(this, arguments);
    };
    let thrownRefused;
    try {
      thrownRefused = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      values.get = realGet;
    }
    assert.equal(thrownRefused.ok, false);
    assert.equal(thrownRefused.code, 'CASH_ALREADY_RUNNING');
    assert.equal(gas.stubs.getUrlFetchCalls().length, 0);
    assert.equal(cashValues()[1][10], 'STARTING');

    setup({cashRows: [rowValues({7: REQUEST, 9: stale, 10: 'STARTING'})]});
    setClock(now);
    reads = 0;
    values.get = function(spreadsheetId, a1) {
      if (String(a1).indexOf('現金レシート') >= 0) {
        reads += 1;
        if (reads >= 2) {
          const response = realGet.apply(this, arguments);
          return {values: (response.values || []).slice(0, 1)};
        }
      }
      return realGet.apply(this, arguments);
    };
    let emptyRefused;
    try {
      emptyRefused = plainCall('startCashRun_', [CUSTOMER]);
    } finally {
      values.get = realGet;
    }
    assert.equal(emptyRefused.ok, false);
    assert.equal(emptyRefused.code, 'CASH_ALREADY_RUNNING');
    assert.equal(runCalls().length, 0);
    assert.equal(cashValues()[1][10], 'STARTING');
    restoreClock();
  });

  function addReviewLog(rows) {
    return gas.stubs.getSpreadsheet(BOOK).insertSheet('処理管理', {
      values: [['fileId', 'claimId', 'execution', 'startedAt', 'heartbeatAt', 'status']]
        .concat(rows),
      maxRows: 40000, maxColumns: 8
    });
  }

  // cashrun 51: 未記帳を「まだ読んでいない」「要確認が残る」に分ける（§7.1 の 12）
  test('cashrun 51: overview splits pending into untouched and remaining by 処理管理', () => {
    const world = setup();
    const jan = addMonth('month-jan', '1月', []);
    addFile('file-review-a', 'A.jpg', 'image/jpeg', jan);
    addFile('file-untouched-b', 'B.jpg', 'image/jpeg', jan);
    addFile('file-error-c', 'C.jpg', 'image/jpeg', jan);
    gas.stubs.createFile('file-direct-a', {name: 'D.jpg', contentType: 'image/jpeg', data: 'x'});
    world.cashFolder.fileIds.push('file-direct-a');
    addReviewLog([
      ['file-review-a', 'claim-1', 'job-1:0', '', '', 'manual_entry'],
      ['file-review-a', 'claim-2', 'job-2:0', '', '', 'manual_entry'],
      ['file-untouched-b', 'claim-3', 'job-3:0', '', '', 'success'],
      ['file-error-c', 'claim-4', 'job-4:0', '', '', 'error'],
      ['file-direct-a', 'claim-5', 'job-5:0', '', '', 'manual_entry']
    ]);

    const result = plainCall('cashOverview_', [CUSTOMER]);
    assert.equal(result.ok, true);
    assert.equal(result.pending, 4);
    assert.equal(result.excluded, 0);
    assert.equal(result.review.available, true);
    assert.equal(result.review.untouched, 2);
    assert.equal(result.review.remaining, 2);
    assert.deepEqual(result.months, [
      {name: '1月', pending: 3, excluded: 0},
      {name: '', pending: 1, excluded: 0}
    ]);
    assert.deepEqual(result.review.months, [
      {name: '1月', untouched: 2, remaining: 1},
      {name: '', untouched: 0, remaining: 1}
    ]);
    assert.equal(result.review.months.length, result.months.length);
  });

  // cashrun 52: 処理管理が読めないときの 3 通り（§7.1 の 12）
  test('cashrun 52: an unreadable 処理管理 makes the split unavailable', () => {
    setup();
    const jan = addMonth('month-jan', '1月', []);
    addFile('file-a', 'a.jpg', 'image/jpeg', jan);
    let result = plainCall('cashOverview_', [CUSTOMER]);
    assert.equal(result.review.available, false);
    assert.equal(result.review.untouched, null);
    assert.equal(result.review.remaining, null);
    assert.deepEqual(result.review.months, []);
    assert.equal(result.pending, 1);

    setup({cashRows: [rowValues({3: 'missing-book-0001', 8: '', 10: ''})]});
    const missing = addMonth('month-jan', '1月', []);
    addFile('file-b', 'b.jpg', 'image/jpeg', missing);
    result = plainCall('cashOverview_', [CUSTOMER]);
    assert.equal(result.review.available, false);
    assert.equal(result.pending, 1);

    const limit = gas.evaluate('CASH_OVERVIEW_LOG_MAX_ROWS_');
    try {
      setup();
      const month = addMonth('month-jan', '1月', []);
      addFile('file-c', 'c.jpg', 'image/jpeg', month);
      addReviewLog([
        ['file-c', 'claim-1', 'job-1:0', '', '', 'manual_entry'],
        ['file-c', 'claim-2', 'job-2:0', '', '', 'manual_entry']
      ]);
      gas.context.CASH_OVERVIEW_LOG_MAX_ROWS_ = 1;
      result = plainCall('cashOverview_', [CUSTOMER]);
      assert.equal(result.review.available, false);
      assert.equal(result.pending, 1);
      assert.deepEqual(result.review.months, []);
    } finally {
      gas.context.CASH_OVERVIEW_LOG_MAX_ROWS_ = limit;
    }
  });

  // cashrun 53: tooMany のときは内訳も返さない（§7.1 の 12）
  test('cashrun 53: tooMany makes the split unavailable', () => {
    setup();
    const jan = addMonth('month-jan', '1月', []);
    addFile('file-a', 'a.jpg', 'image/jpeg', jan);
    addReviewLog([['file-a', 'claim-1', 'job-1:0', '', '', 'manual_entry']]);
    addMonth('month-feb', '2月', []);
    addMonth('month-mar', '3月', []);
    const folderLimit = gas.evaluate('CASH_OVERVIEW_MAX_FOLDERS_');
    try {
      gas.context.CASH_OVERVIEW_MAX_FOLDERS_ = 2;
      const result = plainCall('cashOverview_', [CUSTOMER]);
      assert.equal(result.tooMany, true);
      assert.equal(result.review.available, false);
      assert.equal(result.review.untouched, null);
      assert.equal(result.review.remaining, null);
      assert.deepEqual(result.review.months, []);
    } finally {
      gas.context.CASH_OVERVIEW_MAX_FOLDERS_ = folderLimit;
    }
  });

  // cashrun 54: 数えは Sheets API 0 回・処理管理の範囲の読みは 1 回（§7.1 の 12・C11）
  test('cashrun 54: overview uses no Sheets API and reads the log range once', () => {
    setup();
    const jan = addMonth('month-jan', '1月', []);
    addFile('file-a', 'a.jpg', 'image/jpeg', jan);
    const log = addReviewLog([['file-a', 'claim-1', 'job-1:0', '', '', 'manual_entry']]);
    let rangeReads = 0;
    const realGetRange = log.getRange.bind(log);
    log.getRange = function(rowOrA1, column, numRows, numColumns) {
      if (rowOrA1 === 2 && column === 1) rangeReads += 1;
      return realGetRange(rowOrA1, column, numRows, numColumns);
    };
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    const result = plainCall('cashOverview_', [CUSTOMER]);
    assert.equal(result.review.available, true);
    const api = gas.stubs.getApiCallCounts();
    assert.equal(api.get, 0);
    assert.equal(api.batchGet, 0);
    assert.equal(api.batchUpdate, 0);
    assert.equal(api.rangesWritten, 0);
    assert.equal(rangeReads, 1, '処理管理の範囲の読みが 1 回でない');
  });

  // cashrun 55: 返す値にファイルの名前と処理管理の中身を入れない（§7.1 の 12）
  test('cashrun 55: overview never returns file names or log contents', () => {
    setup();
    const jan = addMonth('month-jan', '1月', []);
    addFile('file-secret-a', '秘密のレシートA.jpg', 'image/jpeg', jan);
    addReviewLog([['file-secret-a', 'claim-secret', 'job-secret:0', '', '', 'manual_entry']]);
    const result = plainCall('cashOverview_', [CUSTOMER]);
    const text = JSON.stringify(result);
    assert.equal(text.indexOf('秘密のレシートA'), -1);
    assert.equal(text.indexOf('file-secret-a'), -1);
    assert.equal(text.indexOf('claim-secret'), -1);
    assert.equal(text.indexOf('job-secret'), -1);
    assert.equal(text.indexOf('manual_entry'), -1);
  });
};
