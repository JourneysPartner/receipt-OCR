'use strict';

/**
 * 現金だけの顧客（仕様 `spec_cash_stage2.md` §4.6）の受入。`cashonly N`。
 * 値はすべて架空。本番の ID・名前・メールアドレスは書かない。
 */
module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const OWNER = 'owner@example.invalid';
  const OTHER = 'reviewer@example.invalid';
  const MASTER = 'co-master-fake';
  const ROOT = 'co-root-000001';
  const PERSONAL = 'co-personal-01';
  const CONTRACT = 'co-contract-fake';
  const CREDIT_TEMPLATE = 'co-credit-template';
  const CREDIT_PARENT = 'co-credit-parent-1';
  const CASH_TEMPLATE = 'co-cash-template-1';
  const CASH_TEMPLATE_PARENT = 'co-cash-tpl-parent';
  const CASHBOOK_FOLDER = 'co-cashbook-folder';
  const WORK = 'co-work-folder-01';
  const SERVICE_ACCOUNT = 'sa@example.invalid';
  const JOB = 'projects/fake-project/locations/asia-northeast1/jobs/fake';
  const INPUT = '入力用';
  const YEAR = 2026;
  const HEADERS = ['顧客ID', '有効', '現金フォルダID', '出納帳ID', '年度', '登録者', '登録日時',
    'requestId', 'execution', '起動日時', '状態', '結果', '終了日時'];
  const ONLY_HEADERS = ['区分', '顧客名', '経費フォルダID', '顧客フォルダID'];
  const PROFILE_KEY = 'CUSTOMER_TEMPLATE_PROFILE_INDIVIDUAL';

  let idCounter = 0;
  function nextId(prefix) { idCounter += 1; return prefix + '-' + String(idCounter).padStart(4, '0'); }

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
  function cashRow(customerId) {
    const rows = cashValues();
    for (let index = 1; index < rows.length; index += 1) {
      if (String(rows[index][0]) === String(customerId)) return {values: rows[index], rowNumber: index + 1};
    }
    return null;
  }
  function copyOps() { return gas.stubs.getDriveOps().filter((item) => item.op === 'copyFile'); }
  function updateOps() { return gas.stubs.getDriveOps().filter((item) => item.op === 'updateFile'); }
  function auditBefore() { return auditRows().length; }

  function syntheticSourceRow() {
    const row = blank(45);
    row[7] = INPUT;
    row[8] = '架空取引先一覧';
    row[9] = 2; row[10] = 3; row[11] = 4; row[12] = 5; row[13] = 6; row[14] = 7;
    row[15] = '1.0';
    row[20] = 'システム情報';
    row[29] = 1;
    row[30] = JSON.stringify({row: 1, allowExtraColumns: true,
      cells: [{column: 2, text: '利用日', match: 'exact'}]});
    row[31] = '{}';
    row[32] = '{}';
    row[33] = 20;
    row[34] = '架空取引先一覧';
    row[37] = '[16]';
    row[41] = 8; row[42] = 10; row[43] = 17; row[44] = 'Q5:R6';
    return row;
  }

  function cashRowValues(customerId, name, cashFolderId, bookId, year, kind, accId, folderId) {
    const row = blank(17);
    row[0] = customerId;
    row[1] = true;
    row[2] = cashFolderId;
    row[3] = bookId || '';
    row[4] = year;
    row[5] = OWNER;
    row[6] = '2026-01-01T00:00:00+09:00';
    if (kind) {
      row[13] = kind;
      row[14] = name || '';
      row[15] = accId || '';
      row[16] = folderId || '';
    }
    return row;
  }

  function addCashOnlyCustomer(id, name, extraChildren) {
    const folder = gas.stubs.createFolder(id, {name: name, parentId: PERSONAL});
    const year = gas.stubs.createFolder(id + '-year', {name: '令和8年分', parentId: folder.id});
    const accounting = gas.stubs.createFolder(id + '-acc', {name: '経費', parentId: year.id});
    const cash = gas.stubs.createFolder(id + '-cash', {name: '現金使用分レシート', parentId: accounting.id});
    const others = [];
    (extraChildren || []).forEach((child) => {
      others.push(gas.stubs.createFolder(nextId(id + '-child'), {name: child.name,
        parentId: accounting.id}));
    });
    return {folder, year, accounting, cash, others};
  }

  function addCardCustomer(id, name) {
    const folder = gas.stubs.createFolder(id, {name: name, parentId: PERSONAL});
    const year = gas.stubs.createFolder(id + '-year', {name: '令和8年分', parentId: folder.id});
    const accounting = gas.stubs.createFolder(id + '-acc', {name: '経費', parentId: year.id});
    const statement = gas.stubs.createFolder(id + '-stmt', {name: 'クレカ明細', parentId: accounting.id});
    const cash = gas.stubs.createFolder(id + '-cash', {name: '現金使用分レシート', parentId: accounting.id});
    return {folder, year, accounting, statement, cash};
  }

  function customerRow(id, name, statementFolderId, active) {
    const row = blank(45);
    row[0] = id;
    row[1] = name;
    row[2] = active === false ? false : true;
    row[3] = statementFolderId || '';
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

  function createContract(entries) {
    const rows = [['', '備考', '備考'], ['', '', ''], ['', '取引先コード', '顧客名']];
    (entries || []).forEach((entry) => rows.push(['', entry.id, entry.name]));
    gas.stubs.createSpreadsheet(CONTRACT, {name: '架空別表', sheets: [
      {name: 'R8.契約内容', values: rows, maxRows: 40, maxColumns: 5}
    ]});
  }

  function setup(options) {
    const opts = options || {};
    idCounter = 0;
    gas.stubs.reset();
    gas.stubs.createSpreadsheet(MASTER, {sheets: [{name: 'seed', values: [['seed']]}]});
    gas.stubs.setActiveSpreadsheet(MASTER);
    gas.call('setMasterSpreadsheetId', [MASTER]);
    gas.call('provisionMasterSheets');
    gas.stubs.setSpreadsheetOwner(MASTER, OWNER);
    gas.stubs.setActiveUser(OWNER);
    gas.evaluate("SETTINGS.PARALLEL_WORK_FOLDER_ID='" + WORK + "';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='';" +
      'SETTINGS.EXECUTION_TIMEOUT_SECONDS=300;' +
      'SETTINGS.SAFETY_MARGIN_SECONDS=60;');

    gas.stubs.createFolder(ROOT, {name: '架空共通'});
    gas.stubs.createFolder(PERSONAL, {name: '個人', parentId: ROOT});
    gas.stubs.createFolder(WORK, {name: '架空作業用'});

    gas.stubs.createSpreadsheet(CREDIT_TEMPLATE, {name: '架空クレカ雛形', sheets: [
      {name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5}
    ]});
    gas.stubs.createFolder(CREDIT_PARENT, {name: '架空クレカ雛形置場', fileIds: [CREDIT_TEMPLATE]});
    gas.stubs.createSpreadsheet(CASH_TEMPLATE, {name: '架空現金雛形', sheets: [
      {name: INPUT, values: [['h1', 'h2', 'h3'], ['', '', ''], ['', '', ''], ['', '', '']],
        maxRows: 20, maxColumns: 5},
      {name: '取込用', values: [['取込A', '取込B', '取込C']], maxRows: 10, maxColumns: 5},
      {name: '処理管理', values: [['管理']], maxRows: 10},
      {name: 'AI詳細ログ', values: [['ログ']], maxRows: 10}
    ]});
    gas.stubs.createFolder(CASH_TEMPLATE_PARENT, {name: '架空現金雛形置場', fileIds: [CASH_TEMPLATE]});
    const bookFolder = gas.stubs.createFolder(CASHBOOK_FOLDER, {name: '架空現金出納帳置場'});

    createContract(opts.contractEntries || [
      {id: 'C001', name: '架空 現金一郎'},
      {id: 'C002', name: '架空 現金二郎'},
      {id: 'C003', name: '架空 現金三郎'},
      {id: 'C004', name: '架空 現金四郎'}
    ]);

    const world = {cashOnly: {}, card: {}};
    (opts.cashOnlyCustomers || []).forEach((spec) => {
      world.cashOnly[spec.key] = addCashOnlyCustomer(spec.id, spec.name, spec.children);
    });
    (opts.cardCustomers || []).forEach((spec) => {
      world.card[spec.key] = addCardCustomer(spec.id, spec.name);
    });

    if (opts.masterRows && opts.masterRows.length) {
      masterSheet().getRange(2, 1, opts.masterRows.length, 45).setValues(opts.masterRows);
    }
    const hasColumns = opts.columns !== false;
    const header = hasColumns ? HEADERS.concat(ONLY_HEADERS) : HEADERS.slice();
    const seedRows = (opts.seedRows || []).map((row) => {
      const padded = row.slice();
      while (padded.length < (hasColumns ? 17 : 13)) padded.push('');
      return padded;
    });
    master().insertSheet('現金レシート', {
      values: [header].concat(seedRows), maxRows: 100, maxColumns: 20
    });

    const profile = plainCall('registrationProfileFromRow_',
      [syntheticSourceRow(), CREDIT_TEMPLATE, 'K9001']);
    props().setProperty(PROFILE_KEY, JSON.stringify(profile));
    props().setProperty('CUSTOMER_ROOT_FOLDER_ID', ROOT);
    props().setProperty('CUSTOMER_ID_SOURCE_SPREADSHEET_ID', CONTRACT);
    props().setProperty('CASH_TEMPLATE_INDIVIDUAL_ID', CASH_TEMPLATE);
    props().setProperty('CASH_CASHBOOK_FOLDER_ID', CASHBOOK_FOLDER);
    props().setProperty('CASH_JOB_RESOURCE', JOB);
    props().setProperty('CASH_SERVICE_ACCOUNT_EMAIL', SERVICE_ACCOUNT);
    props().setProperty('CASH_INPUT_SHEET_NAME', INPUT);

    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetDriveOps();
    gas.stubs.resetWriteLog();
    gas.stubs.clearLogs();
    world.bookFolder = bookFolder;
    return world;
  }

  function request(world, overrides) {
    const c = world.cashOnly.a;
    return Object.assign({
      customerFolderId: c.folder.id,
      accountingFolderId: c.accounting.id,
      cashFolderId: c.cash.id,
      customerId: 'C001',
      customerName: '架空 現金一郎'
    }, overrides || {});
  }

  function withGlobal(name, replacement, fn) {
    const saved = gas.context[name];
    gas.context[name] = replacement;
    try { return fn(); } finally { gas.context[name] = saved; }
  }

  // cashonly 1: 4 列の前と後で今ある入口が同じ、列の前はクレカの行
  test('cashonly 1: without the N–Q headers every existing cash path behaves as before', () => {
    const a = setup({columns: false, cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [cashRowValues('co-card-00001', '', 'co-card-00001-cash', 'co-book-000001', YEAR)]});
    function snapshot(world) {
      return {
        bootstrap: plainCall('webAppBootstrap'),
        inspect: plainCall('webAppCashRegistrationInspect', ['co-card-00001']),
        status: plainCall('cashStatus_', ['co-card-00001']),
        overview: plainCall('cashOverview_', ['co-card-00001'])
      };
    }
    const before = snapshot(a);
    const missing = plainCall('webAppRegisterCashOnly', [request(a)]);
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'CASH_NOT_READY');
    assert.ok(missing.missing.indexOf('CASH_ONLY_COLUMNS') >= 0);

    // 見出しが無ければ、N に CASH_ONLY と手で書いた行もクレカの行。
    cashSheet().getRange(2, 14).setValue('CASH_ONLY');
    const row = cashRow('co-card-00001');
    assert.equal(row.values[13], 'CASH_ONLY');
    const rows = gas.json('cashRows_()');
    assert.equal(rows[0].cashOnly, false, '見出しの無い N を現金だけと読んでいる');
    const customer = plainCall('cashCustomerFor_', ['co-card-00001']);
    assert.equal(customer.ok, true);
    assert.equal(customer.customer.cashOnly, undefined);

    const b = setup({columns: true, cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [cashRowValues('co-card-00001', '', 'co-card-00001-cash', 'co-book-000001', YEAR)]});
    const after = snapshot(b);
    assert.deepEqual(after, before);
  });

  // cashonly 2: 列の準備
  test('cashonly 2: prepare columns is look-only by default and writes after the audit on apply', () => {
    const world = setup({columns: false});
    let result = plainCall('opsPrepareCashOnlyColumns', []);
    assert.deepEqual(result, {plan: 'ADD', applied: false});
    assert.equal(gas.stubs.getWriteLog().length, 0);
    assert.equal(auditRows().length, 0);

    result = plainCall('opsPrepareCashOnlyColumns', [true]);
    assert.equal(result.plan, 'ADD');
    assert.equal(result.applied, true);
    assert.equal(auditOf('CASH_PREPARE', 'PREPARE_CASH_ONLY_COLUMNS').length, 1);
    const log = gas.stubs.getWriteLog();
    const auditIndex = log.findIndex((item) => item.sheetName === '監査ログ');
    const headerIndex = log.findIndex((item) => item.kind === 'values.update' &&
      String(item.a1).indexOf('N1:Q1') >= 0);
    assert.ok(auditIndex >= 0 && headerIndex > auditIndex, '監査の後に見出しを書いていない');
    assert.deepEqual(cashValues()[0].slice(13, 17), ONLY_HEADERS);
    assert.deepEqual(plainCall('opsPrepareCashOnlyColumns', [true]), {plan: 'EXISTS', applied: false});

    const invalid = setup({columns: false});
    cashSheet().getRange(1, 14).setValue('何か');
    gas.stubs.resetWriteLog();
    assert.deepEqual(plainCall('opsPrepareCashOnlyColumns', [true]), {plan: 'INVALID', applied: false});
    assert.equal(gas.stubs.getWriteLog().length, 0);

    setup({columns: false});
    master().deleteSheet(auditSheet());
    let thrown = null;
    try { gas.call('opsPrepareCashOnlyColumns', [true]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.deepEqual(cashValues()[0].slice(13, 17), []);
  });

  // cashonly 3: 一覧の cashOnlyRegistered
  test('cashonly 3: registration start marks only registered cash-only folders', () => {
    const world = setup({
      cashOnlyCustomers: [
        {key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'},
        {key: 'b', id: 'co-cust-00002', name: '架空 現金二郎'}
      ],
      seedRows: [
        cashRowValues('C002', '架空 現金二郎', 'co-cust-00002-cash', 'co-book-000002', YEAR,
          'CASH_ONLY', 'co-cust-00002-acc', 'co-cust-00002'),
        cashRowValues('C003', '架空 現金三郎', 'co-cust-00003-cash', '', YEAR,
          'CASH_ONLY', 'co-cust-00003-acc', 'co-cust-00002')
      ]
    });
    const result = plainCall('webAppRegistrationStart');
    assert.equal(result.ready, true);
    const byId = {};
    result.customerFolders.forEach((item) => { byId[item.folderId] = item; });
    assert.equal(byId['co-cust-00002'].cashOnlyRegistered, true);
    assert.equal(byId['co-cust-00001'].cashOnlyRegistered, false);
    ['folderId', 'folderName', 'displayName', 'registered'].forEach((key) => {
      assert.ok(Object.prototype.hasOwnProperty.call(byId['co-cust-00001'], key), key);
    });
    assert.equal(world.cashOnly.a.folder.name, '架空 現金一郎');
  });

  // cashonly 4: クレカと現金の両方
  test('cashonly 4: a card READY keeps every existing field and adds the found cash folder', () => {
    const world = setup({cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 現金一郎'}]});
    const result = plainCall('webAppRegistrationInspect', ['co-card-00001', {}]);
    assert.equal(result.status, 'READY');
    assert.deepEqual(result.path, ['令和8年分', '経費', 'クレカ明細']);
    assert.equal(result.reiwaYear, 8);
    assert.equal(result.fiscalYear, YEAR);
    assert.deepEqual(result.cardFolders, []);
    assert.equal(result.contract.status, 'MATCHED');
    assert.equal(result.contract.matchedCustomerId, 'C001');
    assert.equal(result.cash.status, 'FOUND');
    assert.equal(result.cash.cashFolderId, 'co-card-00001-cash');
    assert.equal(result.cash.name, '現金使用分レシート');
    assert.deepEqual(result.cash.monthFolders, []);
    assert.equal(world.card.a.statement.name, 'クレカ明細');
  });

  // cashonly 5: クレカだけ・準備不足・cashRows が投げる
  test('cashonly 5: card-only, not-ready and an unreadable cash tab leave the card fields unchanged', () => {
    let world = setup({cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}]});
    world.card.a.cash.name = 'その他';
    let result = plainCall('webAppRegistrationInspect', ['co-card-00001', {}]);
    assert.equal(result.cash.status, 'NONE');

    world = setup({cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}]});
    props().deleteProperty('CASH_SERVICE_ACCOUNT_EMAIL');
    const base = plainCall('webAppRegistrationInspect', ['co-card-00001', {}]);
    assert.equal(base.cash.status, 'NOT_READY');
    assert.equal(base.status, 'READY');
    assert.equal(base.statementFolderId, 'co-card-00001-stmt');

    world = setup({cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}]});
    withGlobal('cashRows_', function() { throw new Error('read denied'); }, () => {
      result = plainCall('webAppRegistrationInspect', ['co-card-00001', {}]);
    });
    assert.equal(result.cash.status, 'STOPPED');
    assert.equal(result.cash.code, 'CASH_TAB_INVALID');
    assert.equal(result.status, 'READY');
    assert.equal(result.statementFolderId, 'co-card-00001-stmt');

    // 現金の部分が万一投げても、クレカの結果は今のまま（D14）。
    setup({cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}]});
    withGlobal('cashRegistrationCash_', function() { throw new Error('boom'); }, () => {
      result = plainCall('webAppRegistrationInspect', ['co-card-00001', {}]);
    });
    assert.equal(result.status, 'READY');
    assert.equal(result.cash.status, 'STOPPED');
  });

  // cashonly 6: 現金だけ
  test('cashonly 6: a cash-only folder becomes READY with choices and cash stages', () => {
    let world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎',
      children: [{name: 'その他'}]}]});
    let result = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(result.status, 'READY');
    assert.equal(result.cashOnly, true);
    assert.equal(result.statementFolderId, '');
    assert.deepEqual(result.statementChoices.map((item) => item.name), ['その他']);
    assert.equal(result.cash.status, 'FOUND');
    assert.equal(result.cash.cashFolderId, 'co-cust-00001-cash');
    assert.equal(result.contract.status, 'MATCHED');
    assert.equal(result.proposedName, '架空 現金一郎');
    assert.equal(result.folderProblem, null);
    assert.equal(result.alreadyRegistered, false);

    world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎',
      children: [{name: '現金予備レシート'}, {name: 'その他'}]}]});
    result = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(result.status, 'NEED_CHOICE');
    assert.equal(result.stage, 'cash');
    assert.equal(result.cashOnly, true);
    const picked = result.choices[0].id;
    const ready = plainCall('webAppRegistrationInspect', ['co-cust-00001', {cash: picked}]);
    assert.equal(ready.status, 'READY');
    assert.equal(ready.cash.cashFolderId, picked);
  });

  // cashonly 7: どちらも無い・明細が 2 つ
  test('cashonly 7: no cash folder or two statement folders keeps the existing statement choice', () => {
    let world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎',
      children: [{name: 'その他'}]}]});
    world.cashOnly.a.cash.name = 'メモ';
    let result = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(result.status, 'NEED_CHOICE');
    assert.equal(result.stage, 'statement');
    assert.deepEqual(result.choices.map((item) => item.name).sort(), ['その他', 'メモ']);

    world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎',
      children: [{name: 'クレカ明細A'}, {name: 'クレカ明細B'}]}]});
    result = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(result.status, 'NEED_CHOICE');
    assert.equal(result.stage, 'statement');
    assert.deepEqual(result.choices.map((item) => item.name).sort(),
      ['クレカ明細A', 'クレカ明細B', '現金使用分レシート']);
    const picked = result.choices[0].id;
    const card = plainCall('webAppRegistrationInspect', ['co-cust-00001', {statement: picked}]);
    assert.equal(card.status, 'READY');
    assert.equal(card.statementFolderId, picked);
  });

  // cashonly 8: 下調べは何も書かない
  test('cashonly 8: every inspect path writes nothing to Sheets, Drive or the audit log', () => {
    const world = setup({
      cashOnlyCustomers: [
        {key: 'a', id: 'co-cust-00001', name: '架空 現金一郎', children: [{name: 'その他'}]},
        {key: 'b', id: 'co-cust-00002', name: '架空 現金二郎', children: [{name: 'クレカ明細A'}, {name: 'クレカ明細B'}]}
      ],
      cardCustomers: [{key: 'c', id: 'co-card-00001', name: '架空 クレカ'}]
    });
    const before = cashValues();
    const writes = gas.stubs.getWriteLog().length;
    const drive = gas.stubs.getDriveWrites().length;
    const audits = auditRows().length;
    plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    plainCall('webAppRegistrationInspect', ['co-cust-00002', {}]);
    plainCall('webAppRegistrationInspect', ['co-card-00001', {}]);
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getWriteLog().length, writes);
    assert.equal(gas.stubs.getDriveWrites().length, drive);
    assert.equal(auditRows().length, audits);
    assert.equal(world.cashOnly.a.folder.name, '架空 現金一郎');
  });

  // cashonly 9: 経費のたどり（D3）
  test('cashonly 9: the accounting traversal rejects every wrong shape and depth', () => {
    let world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    const acc = world.cashOnly.a.accounting;
    assert.equal(plainCall('cashOnlyTraverseAccounting_', [acc.id]).ok, true);

    acc.name = 'クレカ明細';
    assert.equal(plainCall('cashOnlyTraverseAccounting_', [acc.id]).code, 'FOLDER_STRUCTURE');
    acc.name = '現金使用分';
    assert.equal(plainCall('cashOnlyTraverseAccounting_', [acc.id]).code, 'FOLDER_STRUCTURE');
    acc.name = '経費';

    const extra = gas.stubs.createFolder('co-extra-parent', {name: '別の親'});
    extra.subFolderIds.push(acc.id);
    assert.equal(plainCall('cashOnlyTraverseAccounting_', [acc.id]).code, 'FOLDER_STRUCTURE');
    extra.subFolderIds.length = 0;

    world.cashOnly.a.year.name = '2026年分';
    assert.equal(plainCall('cashOnlyTraverseAccounting_', [acc.id]).code, 'FOLDER_STRUCTURE');

    world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    gas.stubs.getFolderById;
    const personal = gas.stubs.createFolder('co-personal-02', {name: '個人'});
    // 個人でない段
    const wrong = gas.stubs.createFolder('co-wrong-acc1', {name: '経費', parentId: 'co-cust-00001'});
    const wrong2 = gas.stubs.createFolder('co-wrong-year1', {name: '令和8年分', parentId: 'co-wrong-acc1'});
    assert.equal(plainCall('cashOnlyTraverseAccounting_', ['co-wrong-acc1']).code, 'FOLDER_STRUCTURE');
    // 深さ 6（余分な段）
    const deepRoot = gas.stubs.createFolder('co-deep-root', {name: '共通'});
    const deepA = gas.stubs.createFolder('co-deep-a', {name: '段A', parentId: deepRoot.id});
    const deepB = gas.stubs.createFolder('co-deep-b', {name: '段B', parentId: deepA.id});
    const deepC = gas.stubs.createFolder('co-deep-c', {name: '段C', parentId: deepB.id});
    const deepAcc = gas.stubs.createFolder('co-deep-acc', {name: '経費', parentId: deepC.id});
    const savedRoot = props().getProperty('CUSTOMER_ROOT_FOLDER_ID');
    props().setProperty('CUSTOMER_ROOT_FOLDER_ID', deepRoot.id);
    assert.equal(plainCall('cashOnlyTraverseAccounting_', [deepAcc.id]).code, 'FOLDER_STRUCTURE');
    props().setProperty('CUSTOMER_ROOT_FOLDER_ID', savedRoot);

    // 顧客フォルダが要求と違う
    const other = addCashOnlyCustomer('co-cust-00002', '架空 現金二郎');
    const mismatch = plainCall('webAppRegisterCashOnly', [request(world, {
      customerFolderId: other.folder.id, customerName: '架空 現金二郎'
    })]);
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, 'FOLDER_STRUCTURE');
  });

  // cashonly 10: D2
  test('cashonly 10: master ids and card folders stop a cash-only registration', () => {
    let world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      masterRows: [customerRow('C001', '架空 別顧客', 'co-card-stmt-1')]});
    let inspect = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    const entry = inspect.contract.entries.filter((item) => item.customerId === 'C001')[0];
    assert.equal(entry.problem, 'CASH_ONLY_IN_MASTER');
    let result = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_ONLY_IN_MASTER');

    world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      masterRows: [customerRow('C099', '架空 別顧客', 'co-cust-00001-cash')]});
    inspect = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(inspect.folderProblem, 'CASH_ONLY_HAS_CARD_FOLDER');
    result = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(result.code, 'CASH_ONLY_HAS_CARD_FOLDER');

    const shapes = [
      (w) => customerRow('C098', '架空 別顧客', w.cashOnly.a.accounting.id),
      (w) => customerRow('C097', '架空 別顧客', w.cashOnly.a.folder.id),
      (w) => customerRow('C096', '架空 別顧客', w.cashOnly.a.year.id)
    ];
    shapes.forEach((makeRow) => {
      const w = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
      masterSheet().getRange(2, 1, 1, 45).setValues([makeRow(w)]);
      assert.equal(plainCall('webAppRegisterCashOnly', [request(w)]).code,
        'CASH_ONLY_HAS_CARD_FOLDER');
    });
  });

  // cashonly 11: D4
  test('cashonly 11: the same customer folder, accounting folder or cash folder is refused', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [cashRowValues('C009', '架空 先客', 'co-other-cash-1', 'co-book-000009', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')]});
    let inspect = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(inspect.folderProblem, 'CASH_ONLY_ALREADY_REGISTERED');
    let result = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(result.code, 'CASH_ONLY_ALREADY_REGISTERED');

    const sameP = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [cashRowValues('C009', '架空 先客', 'co-other-cash-1', 'co-book-000009', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-other-folder-1')]});
    result = plainCall('webAppRegisterCashOnly', [request(sameP)]);
    assert.equal(result.code, 'CASH_ONLY_ALREADY_REGISTERED');

    const usedCash = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [cashRowValues('C009', '架空 先客', 'co-cust-00001-cash', 'co-book-000009', YEAR)]});
    inspect = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    // 現金の下調べが STOPPED のときは、画面は今の明細の段の NEED_CHOICE のまま（§4.5 の 5）。
    assert.equal(inspect.status, 'NEED_CHOICE');
    assert.equal(inspect.stage, 'statement');
    result = plainCall('webAppRegisterCashOnly', [request(usedCash)]);
    assert.equal(result.code, 'CASH_FOLDER_IN_USE');
  });

  // cashonly 12: D5
  test('cashonly 12: contract ids, case, and every name check are enforced', () => {
    let world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    assert.equal(plainCall('webAppRegisterCashOnly', [request(world, {customerId: 'C099'})]).code,
      'ID_NOT_IN_CONTRACT');
    assert.equal(plainCall('webAppRegisterCashOnly', [request(world, {customerId: 'BAD!'})]).code,
      'ID_FORMAT');

    world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      contractEntries: [{id: 'C001', name: '架空 現金一郎'}, {id: 'C001', name: '架空 重複'}]});
    assert.equal(plainCall('webAppRegisterCashOnly', [request(world)]).code,
      'ID_REPEATED_IN_CONTRACT');

    world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    let result = plainCall('webAppRegisterCashOnly', [request(world, {customerId: 'c001'})]);
    assert.equal(result.ok, true);
    assert.equal(cashRow('C001').values[0], 'C001', '別表の書き方の ID を使っていない');

    const names = [
      ['', 'NAME_EMPTY'],
      ['あ'.repeat(51), 'NAME_TOO_LONG'],
      ['架空\u0001名前', 'NAME_INVALID_CHAR'],
      ['架空 名前_20260101-0101', 'NAME_RESERVED_SUFFIX']
    ];
    names.forEach(([name, code]) => {
      const w = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
      assert.equal(plainCall('webAppRegisterCashOnly', [request(w, {customerName: name})]).code, code);
    });

    let w = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      masterRows: [customerRow('C050', '同じ 名前', 'co-card-stmt-1')]});
    assert.equal(plainCall('webAppRegisterCashOnly',
      [request(w, {customerName: '同じ 名前'})]).code, 'NAME_DUPLICATE');

    w = setup({cashOnlyCustomers: [
      {key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'},
      {key: 'b', id: 'co-cust-00002', name: '架空 現金二郎'}
    ], seedRows: [cashRowValues('C002', '同じ 名前', 'co-cust-00002-cash', 'co-book-000002', YEAR,
      'CASH_ONLY', 'co-cust-00002-acc', 'co-cust-00002')]});
    assert.equal(plainCall('webAppRegisterCashOnly',
      [request(w, {customerName: '同じ 名前'})]).code, 'NAME_DUPLICATE');
  });

  // cashonly 13: 登録の流れ
  test('cashonly 13: registration audits first, writes A–Q, copies, shares, then D and B', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    const masterBefore = plain(masterSheet().getDataRange().getValues());
    const result = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(result.ok, true);
    assert.equal(result.customerId, 'C001');
    const row = cashRow('C001');
    assert.equal(row.values[1], true);
    assert.equal(row.values[2], 'co-cust-00001-cash');
    assert.ok(String(row.values[3]).length > 0);
    assert.equal(row.values[4], YEAR);
    assert.equal(row.values[13], 'CASH_ONLY');
    assert.equal(row.values[14], '架空 現金一郎');
    assert.equal(row.values[15], 'co-cust-00001-acc');
    assert.equal(row.values[16], 'co-cust-00001');
    assert.equal(copyOps().length, 1);
    assert.equal(copyOps()[0].name, '架空 現金一郎_現金出納帳_' + YEAR);
    assert.equal(String(gas.stubs.getSpreadsheet(String(row.values[3])).appProperties.cashCustomerId),
      'C001');
    assert.equal(auditOf('CASH_REGISTER', 'WEBAPP').length, 1);
    assert.deepEqual(plain(masterSheet().getDataRange().getValues()), masterBefore, 'D1: master changed');
    const log = gas.stubs.getWriteLog();
    const auditIndex = log.findIndex((item) => item.sheetName === '監査ログ');
    const aIndex = log.findIndex((item) => item.kind === 'values.update' &&
      /!A2:Q2$/.test(String(item.a1)));
    const dIndex = log.findIndex((item) => item.kind === 'values.update' &&
      (/!C2:D2$/.test(String(item.a1)) || /!D2(:D2)?$/.test(String(item.a1))));
    const bIndex = log.findIndex((item) => item.kind === 'values.update' &&
      /!B2(:B2)?$/.test(String(item.a1)));
    assert.ok(auditIndex >= 0 && aIndex > auditIndex, '監査より先に行を書いている');
    assert.ok(dIndex > aIndex && bIndex > dIndex, 'D → B の順でない');
  });

  // cashonly 14: 監査が書けない
  test('cashonly 14: a failed audit writes no row, copy or share', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    master().deleteSheet(auditSheet());
    const before = cashValues();
    let thrown = null;
    try { gas.call('webAppRegisterCashOnly', [request(world)]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);
    assert.equal(gas.stubs.getDriveWrites().length, 0);
  });

  // cashonly 15: 押し直しと途中の続き
  test('cashonly 15: pressing again or resuming creates no second row or cashbook', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    assert.equal(plainCall('webAppRegisterCashOnly', [request(world)]).ok, true);
    const rows = cashValues().length;
    const second = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(second.ok, true);
    assert.equal(second.alreadyRegistered, true);
    assert.equal(cashValues().length, rows);
    assert.equal(copyOps().length, 1);

    // D が入ったまま B が false の続き。
    cashSheet().getRange(2, 2).setValue(false);
    const resumed = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(resumed.ok, true);
    assert.equal(copyOps().length, 1);
    assert.equal(cashValues().length, rows);
    assert.equal(cashRow('C001').values[1], true);

    // D が空の続き。
    cashSheet().getRange(2, 2).setValue(false);
    cashSheet().getRange(2, 4).setValue('');
    const resumedEmpty = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(resumedEmpty.ok, true);
    assert.equal(copyOps().length, 1);
    assert.equal(cashValues().length, rows);
  });

  // cashonly 16: ロックの中の読み直し
  test('cashonly 16: fresh reads inside the lock stop a stale master or a folder conflict', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    masterSheet().getRange(2, 1, 1, 45).setValues([
      customerRow('C001', '架空 現金一郎', 'co-card-stmt-1')]);
    const before = cashValues();
    let result;
    withGlobal('registrationMasterRows_', function() { return []; }, () => {
      result = plainCall('webAppRegisterCashOnly', [request(world)]);
    });
    assert.equal(result.code, 'CASH_ONLY_IN_MASTER');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);

    const world2 = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [cashRowValues('C009', '架空 先客', 'co-other-cash-1', 'co-book-000009', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-other-folder-1')]});
    const before2 = cashValues();
    withGlobal('cashRows_', function() { return []; }, () => {
      result = plainCall('webAppRegisterCashOnly', [request(world2)]);
    });
    assert.equal(result.code, 'CASH_ONLY_ALREADY_REGISTERED');
    assert.deepEqual(cashValues(), before2);
    assert.equal(copyOps().length, 0);
  });

  // cashonly 17: 経費の直下にクレカの型の子
  test('cashonly 17: a card folder under the accounting folder stops the cash-only entry', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    gas.stubs.createFolder('co-card-child-1', {name: 'クレカ明細',
      parentId: world.cashOnly.a.accounting.id});
    const before = cashValues();
    const result = plainCall('webAppRegisterCashOnly', [request(world)]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'FOLDER_STRUCTURE');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);
  });

  // cashonly 18: cashCustomerFor_
  test('cashonly 18: cashCustomerFor_ returns the card customer or the cash-only shape', () => {
    const world = setup({cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [
        cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
          'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')
      ]});
    const card = plainCall('cashCustomerFor_', ['co-card-00001']);
    assert.equal(card.ok, true);
    assert.equal(card.customer.cashOnly, undefined);
    assert.deepEqual(card.customer, plainCall('getCustomerById', ['co-card-00001']));
    const cash = plainCall('cashCustomerFor_', ['C001']);
    assert.equal(cash.ok, true);
    assert.equal(cash.customer.cashOnly, true);
    assert.equal(cash.customer.accountingFolderId, 'co-cust-00001-acc');
    assert.equal(cash.customer.customerFolderId, 'co-cust-00001');

    const bad = [
      [cashRowValues('C010', '', 'co-cust-00001-cash', '', YEAR, 'CASH_ONLY',
        'co-cust-00001-acc', 'co-cust-00001'), 'CASH_TAB_INVALID'],
      [cashRowValues('C011', '架空 名前', 'co-cust-00001-cash', '', YEAR, 'CASH_ONLY',
        'bad', 'co-cust-00001'), 'CASH_TAB_INVALID'],
      [cashRowValues('C012', '架空 名前', 'co-cust-00001-cash', '', 1999, 'CASH_ONLY',
        'co-cust-00001-acc', 'co-cust-00001'), 'CASH_TAB_INVALID'],
      [cashRowValues('C013', '架空 名前', 'co-cust-00001-cash', '', YEAR), 'CASH_NOT_REGISTERED']
    ];
    bad.forEach(([row, code]) => {
      const w = setup({columns: true, seedRows: [row]});
      const got = plainCall('cashCustomerFor_', [row[0]]);
      assert.equal(got.code, code, row[0] + ' ' + JSON.stringify(got));
      assert.equal(w.cashOnly && Object.keys(w.cashOnly).length, 0);
    });
    assert.equal(plainCall('cashCustomerFor_', ['C099']).code, 'CASH_NOT_REGISTERED');
  });

  // cashonly 19: D6（後でクレカ）
  test('cashonly 19: a later card customer wins, the same parent keeps working and a different parent stops', () => {
    let world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    const cash = world.cashOnly.a;
    const statement = gas.stubs.createFolder('co-cust-00001-stmt2', {name: 'クレカ明細',
      parentId: cash.accounting.id});
    masterSheet().getRange(2, 1, 1, 45).setValues([
      customerRow('C001', '架空 現金一郎', statement.id)]);
    master().insertSheet('seed2', {values: [['x']]});
    const book = gas.stubs.createSpreadsheet('co-book-000001', {name: '架空 現金一郎_現金出納帳_' + YEAR,
      sheets: [{name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5},
        {name: '実行状況', values: [['claimId', 'execution', 'requestId', 'startedAt', 'heartbeatAt',
          'state', 'summary', 'finishedAt']], maxRows: 20, maxColumns: 8}]});
    book.appProperties = {cashCustomerId: 'C001'};
    world.bookFolder.fileIds.push('co-book-000001');
    cashSheet().getRange(2, 1, 1, 17).setValues([
      cashRowValues('C001', '架空 現金一郎', cash.cash.id, 'co-book-000001', YEAR,
        'CASH_ONLY', cash.accounting.id, cash.folder.id)]);

    let inspect = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(inspect.status, 'READY');
    assert.equal(inspect.cashOnly, undefined);
    assert.equal(inspect.cash.status, 'REGISTERED');
    assert.equal(inspect.cash.registeredCustomerId, 'C001');

    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: JOB + '/executions/fake-1'}}} : {code: 200, body: {}}));
    const started = plainCall('webAppStartCashRun', ['C001']);
    assert.equal(started.ok, true);
    const bootstrap = plainCall('webAppBootstrap');
    const match = bootstrap.customers.filter((item) => item.customerId === 'C001');
    assert.equal(match.length, 1);
    assert.equal(match[0].cashOnly, undefined);
    assert.equal(match[0].cash.registered, true);

    // P が D の親と違う
    cashSheet().getRange(2, 16).setValue('co-other-folder-1');
    const conflictStart = plainCall('webAppStartCashRun', ['C001']);
    assert.equal(conflictStart.code, 'CASH_CUSTOMER_CONFLICT');
    const conflictOverview = plainCall('cashOverview_', ['C001']);
    assert.equal(conflictOverview.code, 'CASH_CUSTOMER_CONFLICT');
    const conflictRegister = plainCall('webAppRegisterCashReceipts',
      [{customerId: 'C001', cashFolderId: cash.cash.id}]);
    assert.equal(conflictRegister.code, 'CASH_CUSTOMER_CONFLICT');
  });

  // cashonly 20: 起動（現金だけ）
  test('cashonly 20: a cash-only start sends the row folders and re-traverses every time', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001',
        YEAR, 'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')]});
    gas.stubs.createSpreadsheet('co-book-000001', {name: '架空 現金一郎_現金出納帳_' + YEAR,
      sheets: [{name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5},
        {name: '実行状況', values: [['claimId', 'execution', 'requestId', 'startedAt', 'heartbeatAt',
          'state', 'summary', 'finishedAt']], maxRows: 20, maxColumns: 8}]});
    gas.stubs.getSpreadsheet('co-book-000001').appProperties = {cashCustomerId: 'C001'};
    world.bookFolder.fileIds.push('co-book-000001');
    gas.stubs.setUrlFetchHandler((request) => (request.method === 'POST' ?
      {code: 200, body: {metadata: {name: JOB + '/executions/fake-1'}}} : {code: 200, body: {}}));
    const result = plainCall('webAppStartCashRun', ['C001']);
    assert.equal(result.ok, true);
    const run = gas.stubs.getUrlFetchCalls().filter((call) => call.url.indexOf(':run') >= 0)[0];
    const env = JSON.parse(String(run.payload)).overrides.containerOverrides[0].env;
    assert.deepEqual(env.map((item) => item.name), ['RUN_MODE', 'TARGET_SCOPE', 'TARGET_FOLDER_ID',
      'TARGET_CASHBOOK_ID', 'TARGET_LABEL', 'RUN_REQUEST_ID']);
    assert.equal(env[2].value, 'co-cust-00001-cash');
    assert.equal(env[3].value, 'co-book-000001');

    // 経費のフォルダを動かす
    world.cashOnly.a.year.subFolderIds = world.cashOnly.a.year.subFolderIds
      .filter((id) => id !== world.cashOnly.a.accounting.id);
    const moved = plainCall('webAppStartCashRun', ['C001']);
    assert.equal(moved.code, 'FOLDER_STRUCTURE');
    assert.equal(gas.stubs.getUrlFetchCalls().filter((call) => call.url.indexOf(':run') >= 0).length, 1);

    gas.stubs.resetApiCallCounts();
    const status = plainCall('cashStatus_', ['C001']);
    const api = gas.stubs.getApiCallCounts();
    assert.equal(api.batchGet, 0);
    assert.equal(api.get, 0);
    assert.ok(status.state);
  });

  // cashonly 21: bootstrap
  test('cashonly 21: bootstrap shows cash-only customers only to the owner and hides exclusions', () => {
    const world = setup({
      cashOnlyCustomers: [
        {key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'},
        {key: 'b', id: 'co-cust-00002', name: '架空 現金二郎'},
        {key: 'c', id: 'co-cust-00003', name: '架空 現金三郎'}
      ],
      cardCustomers: [{key: 'z', id: 'co-card-00001', name: '架空 クレカ'}],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [
        cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
          'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001'),
        Object.assign(cashRowValues('C002', '架空 現金二郎', 'co-cust-00002-cash', 'co-book-000002', YEAR,
          'CASH_ONLY', 'co-cust-00002-acc', 'co-cust-00002'), {1: false}),
        cashRowValues('C003', '架空 現金三郎', 'co-cust-00003-cash', '', YEAR,
          'CASH_ONLY', 'co-cust-00003-acc', 'co-cust-00003')
      ]
    });
    let result = plainCall('webAppBootstrap');
    const ids = result.customers.map((item) => item.customerId);
    assert.equal(ids.indexOf('C001') >= 0, true);
    assert.equal(ids.indexOf('C002') >= 0, false, 'B=false の行を出している');
    assert.equal(ids.indexOf('C003') >= 0, false, 'D の空の行を出している');
    const only = result.customers.filter((item) => item.customerId === 'C001')[0];
    assert.equal(only.cashOnly, true);
    assert.equal(only.customerName, '架空 現金一郎');
    assert.deepEqual(Object.keys(only).sort(),
      ['canImport', 'cash', 'cashOnly', 'customerCategory', 'customerId', 'customerName']);
    const card = result.customers.filter((item) => item.customerId === 'co-card-00001')[0];
    assert.deepEqual(Object.keys(card).sort(),
      ['canImport', 'cash', 'customerCategory', 'customerId', 'customerName']);

    // 顧客マスターに同じ ID があれば出さない
    masterSheet().getRange(2, 1, 1, 45).setValues([customerRow('C001', '架空 現金一郎', 'co-card-stmt-1')]);
    result = plainCall('webAppBootstrap');
    assert.equal(result.customers.some((item) => item.cashOnly === true && item.customerId === 'C001'), false);

    // 同じ ID の行が 2 つなら出さない
    const dup = setup({
      cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [
        cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
          'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001'),
        cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
          'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')
      ]
    });
    result = plainCall('webAppBootstrap');
    assert.equal(result.customers.some((item) => item.cashOnly === true), false);

    // 顧客マスターが読めなければ足さない
    const unreadable = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')]});
    withGlobal('cashMasterIdKeys_', function() { throw new Error('read denied'); }, () => {
      result = plainCall('webAppBootstrap');
    });
    assert.equal(result.customers.some((item) => item.cashOnly === true), false);

    // 並びは名前 → ID
    const sorted = setup({
      cashOnlyCustomers: [
        {key: 'b', id: 'co-cust-00002', name: 'あ 次郎'},
        {key: 'a', id: 'co-cust-00001', name: 'あ 太郎'}
      ],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [
        cashRowValues('C002', 'あ 次郎', 'co-cust-00002-cash', 'co-book-000002', YEAR,
          'CASH_ONLY', 'co-cust-00002-acc', 'co-cust-00002'),
        cashRowValues('C001', 'あ 太郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
          'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')
      ]
    });
    result = plainCall('webAppBootstrap');
    const names = result.customers.filter((item) => item.cashOnly === true)
      .map((item) => item.customerName);
    assert.deepEqual(names, ['あ 太郎', 'あ 次郎']);
    assert.equal(unreadable.cashOnly.a.folder.name, '架空 現金一郎');
    assert.equal(sorted.cashOnly.a.folder.name, 'あ 太郎');

    // オーナーでない人（確認担当者）には現金だけの顧客を出さない（D10）。
    const otherWorld = setup({
      cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')]
    });
    const rowValues = masterSheet().getRange(2, 1, 1, 45).getValues()[0];
    rowValues[16] = OTHER;
    masterSheet().getRange(2, 1, 1, 45).setValues([rowValues]);
    gas.stubs.setActiveUser(OTHER);
    result = plainCall('webAppBootstrap');
    assert.equal(result.isOwner, false);
    assert.equal(result.customers.some((item) => item.cashOnly === true), false);
    assert.equal(otherWorld.cashOnly.a.folder.name, '架空 現金一郎');
  });

  // cashonly 22: 数えはオーナーだけ
  test('cashonly 22: the cash overview is owner-only and works for a cash-only customer', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')]});
    gas.stubs.createSpreadsheet('co-book-000001', {name: '架空 現金一郎_現金出納帳_' + YEAR,
      sheets: [{name: INPUT, values: [['h']], maxRows: 20, maxColumns: 5}]});
    gas.stubs.getSpreadsheet('co-book-000001').appProperties = {cashCustomerId: 'C001'};
    const result = plainCall('webAppCashOverview', ['C001']);
    assert.equal(result.ok, true);
    assert.equal(result.link, 'OK');
    gas.stubs.setActiveUser(OTHER);
    assert.throws(() => gas.call('webAppCashOverview', ['C001']),
      (error) => error && error.name === 'AuthorizationError');
  });

  // cashonly 23: 登録の入口の認可
  test('cashonly 23: the cash-only registration entry rejects a non-owner without writes', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    gas.stubs.setActiveUser(OTHER);
    const before = cashValues();
    assert.throws(() => gas.call('webAppRegisterCashOnly', [request(world)]),
      (error) => error && error.name === 'AuthorizationError');
    assert.deepEqual(cashValues(), before);
    assert.equal(gas.stubs.getDriveWrites().length, 0);
  });

  // cashonly 24: メール・トークンを出さない
  test('cashonly 24: no email address or token appears in logs, returns or exceptions', () => {
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}]});
    const inspect = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    const result = plainCall('webAppRegisterCashOnly', [request(world)]);
    const text = JSON.stringify({inspect, result});
    assert.equal(text.indexOf(OWNER), -1);
    assert.equal(text.indexOf(SERVICE_ACCOUNT), -1);
    assert.equal(gas.stubs.getLogs().join('\n').indexOf(OWNER), -1);
    let thrown = null;
    try {
      gas.call('webAppRegisterCashOnly', [request(world, {customerFolderId: 'co-missing-01',
        customerName: '架空 失敗'})]);
    } catch (error) { thrown = error; }
    if (thrown) {
      assert.equal(String(thrown.message).indexOf(OWNER), -1);
      assert.equal(String(thrown.message).indexOf(SERVICE_ACCOUNT), -1);
    }
  });

  // cashonly 25: 名前が NFKC で変わる（全角空白）現金だけの顧客
  test('cashonly 25: a full-width-space name registers as typed and repeats without a second row', () => {
    const name = '架空　現金一郎';
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: name}]});
    const result = plainCall('webAppRegisterCashOnly', [request(world, {customerName: name})]);
    assert.equal(result.ok, true, JSON.stringify(result));
    const row = cashRow('C001');
    assert.equal(row.values[14], name, 'O が打った字のままになっていない');
    assert.equal(copyOps()[0].name, name + '_現金出納帳_' + YEAR);
    const rowCount = cashValues().length;
    const copyCount = copyOps().length;
    const second = plainCall('webAppRegisterCashOnly', [request(world, {customerName: name})]);
    assert.equal(second.ok, true);
    assert.equal(second.alreadyRegistered, true);
    assert.equal(cashValues().length, rowCount);
    assert.equal(copyOps().length, copyCount);
  });

  // cashonly 26: 全角空白の名前の、途中で止まった行の続き
  test('cashonly 26: a half-finished full-width-name row resumes with the same request', () => {
    const name = '架空　現金一郎';
    const world = setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: name}],
      seedRows: [Object.assign(cashRowValues('C001', name, 'co-cust-00001-cash', '', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001'), {1: false})]});
    const result = plainCall('webAppRegisterCashOnly', [request(world, {customerName: name})]);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.notEqual(result.code, 'CASH_ALREADY_REGISTERED');
    assert.equal(cashRow('C001').values[1], true);
  });

  // cashonly 27: cashCustomerFor_ の名前は O のまま
  test('cashonly 27: cashCustomerFor_ returns the raw trimmed O with the full-width space kept', () => {
    const name = '架空　現金一郎';
    setup({seedRows: [cashRowValues('C001', name, 'co-cust-00001-cash', 'co-book-000001', YEAR,
      'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')]});
    const cash = plainCall('cashCustomerFor_', ['C001']);
    assert.equal(cash.ok, true);
    assert.equal(cash.customer.customerName, name);
  });

  // cashonly 28: 現金だけの結果が使える形になるまで、今の NEED_CHOICE を返す
  test('cashonly 28: the old statement NEED_CHOICE stays until the cash-only result is usable', () => {
    const folder = {key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'};
    let baseline;
    setup({columns: false, cashOnlyCustomers: [folder]});
    let normal = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    withGlobal('cashOnlyRegistrationInspect_', function() { return null; }, () => {
      baseline = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    });
    assert.equal(normal.status, 'NEED_CHOICE');
    assert.equal(normal.stage, 'statement');
    assert.deepEqual(normal, baseline);
    let ops = plainCall('opsCashOnlyInspect', ['co-cust-00001']);
    assert.equal(ops.status, 'STOPPED');
    assert.equal(ops.code, 'CASH_NOT_READY');

    setup({cashOnlyCustomers: [folder],
      seedRows: [cashRowValues('C009', '架空 先客', 'co-cust-00001-cash', 'co-book-000009', YEAR)]});
    normal = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    withGlobal('cashOnlyRegistrationInspect_', function() { return null; }, () => {
      baseline = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    });
    assert.equal(normal.status, 'NEED_CHOICE');
    assert.equal(normal.stage, 'statement');
    assert.deepEqual(normal, baseline);
    ops = plainCall('opsCashOnlyInspect', ['co-cust-00001']);
    assert.equal(ops.status, 'STOPPED');
    assert.equal(ops.code, 'CASH_FOLDER_IN_USE');
  });

  // cashonly 29: 同じ ID の行が 2 つ（片方は現金だけでない）なら bootstrap に出さない
  test('cashonly 29: a cash-only id with a second non-qualifying row is not listed', () => {
    setup({masterRows: [customerRow('co-card-00001', '架空 クレカ', 'co-card-00001-stmt')],
      seedRows: [
        cashRowValues('C001', '', 'co-other-cash-1', '', YEAR),
        cashRowValues('C001', '架空 現金一郎', 'co-cust-00001-cash', 'co-book-000001', YEAR,
          'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001')
      ]});
    const result = plainCall('webAppBootstrap');
    assert.equal(result.customers.some((item) => item.customerId === 'C001'), false);
  });

  // cashonly 30: 途中の行の下調べは、打った名前（O）を案にする
  test('cashonly 30: inspecting a half-finished row proposes its stored O', () => {
    const stored = '架空　保存 太郎';
    setup({cashOnlyCustomers: [{key: 'a', id: 'co-cust-00001', name: '架空 現金一郎'}],
      seedRows: [Object.assign(cashRowValues('C001', stored, 'co-cust-00001-cash', '', YEAR,
        'CASH_ONLY', 'co-cust-00001-acc', 'co-cust-00001'), {1: false})]});
    const result = plainCall('webAppRegistrationInspect', ['co-cust-00001', {}]);
    assert.equal(result.status, 'READY');
    assert.equal(result.proposedName, stored);
    assert.equal(result.nameProblem, null);
  });

  // cashonly 31: 登録済みでも P が明細フォルダの親と違えば止める
  test('cashonly 31: a registered cash row whose P differs from the statement parent is a conflict', () => {
    setup({cardCustomers: [{key: 'a', id: 'co-card-00001', name: '架空 クレカ'}],
      seedRows: [cashRowValues('C001', '架空 現金一郎', 'co-card-00001-cash', 'co-book-000001',
        YEAR, 'CASH_ONLY', 'co-other-folder-1', 'co-card-00001')]});
    const result = plainCall('webAppRegistrationInspect', ['co-card-00001', {}]);
    assert.equal(result.status, 'READY');
    assert.equal(result.cash.status, 'STOPPED');
    assert.equal(result.cash.code, 'CASH_CUSTOMER_CONFLICT');
  });
};
