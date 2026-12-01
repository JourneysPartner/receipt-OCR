'use strict';

/**
 * 現金レシートの登録（仕様 `spec_cash_integration.md` §5.3〜§5.5・§5.7）の受入。
 * 値はすべて架空。本番の ID・名前・メールアドレスは書かない。
 */
module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const OWNER = 'owner@example.invalid';
  const OTHER_USER = 'reviewer@example.invalid';
  const MASTER = 'cash-master-fake';
  const CREDIT_TEMPLATE = 'credit-template-fake';
  const CREDIT_PARENT = 'credit-parent-fake';
  const CASH_TEMPLATE = 'cash-template-fake';
  const CASH_TEMPLATE_PARENT = 'cash-template-parent-fake';
  const CASHBOOK_FOLDER = 'cashbook-folder-fake';
  const SERVICE_ACCOUNT = 'sa@example.invalid';
  const JOB_RESOURCE = 'projects/fake-project/locations/asia-northeast1/jobs/fake-job';
  const INPUT_SHEET = '入力用';
  const HEADERS = ['顧客ID', '有効', '現金フォルダID', '出納帳ID', '年度', '登録者', '登録日時',
    'requestId', 'execution', '起動日時', '状態', '結果', '終了日時'];
  const CUSTOMER_A = 'CUST-A-0001';
  const CUSTOMER_B = 'CUST-B-0002';
  const CUSTOMER_CORP = 'CUST-C-0003';
  const NAME_A = '架空 太郎';
  const NAME_B = '架空 次郎';
  const YEAR = 2026;
  const BOOK_NAME = NAME_A + '_現金出納帳_' + YEAR;
  const CASH_A = 'cashA00001x';
  const CASH_A_2 = 'cashA00002x';
  const CASH_B = 'cashB00001x';
  const CASH_CORP = 'cashC00001x';
  const REPLACEMENT = 'pickA00001x';
  const PROFILE_KEY = 'CUSTOMER_TEMPLATE_PROFILE_INDIVIDUAL';

  function master() { return gas.stubs.getSpreadsheet(MASTER); }
  function masterSheet() { return master().getSheetByName('顧客マスター'); }
  function auditSheet() { return master().getSheetByName('監査ログ'); }
  function cashSheet() { return master().getSheetByName('現金レシート'); }
  function templateSheet(name) {
    return gas.stubs.getSpreadsheet(CASH_TEMPLATE).getSheetByName(name);
  }
  function plainCall(name, args) {
    const result = gas.call(name, args || []);
    return result === undefined ? undefined : plain(result);
  }
  function props() { return gas.context.PropertiesService.getScriptProperties(); }
  function blank(length) { return Array(length).fill(''); }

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
  function editorAdds() { return gas.stubs.getDriveOps().filter((item) => item.op === 'addEditor'); }
  function folderFileIds(folderId) {
    return plain(gas.evaluate(
      "(function(){var it=DriveApp.getFolderById('" + folderId + "').getFiles();" +
      ' var out=[]; while(it.hasNext()){out.push(String(it.next().getId()));} return out;})()'));
  }
  function request(world, overrides) {
    return Object.assign({customerId: CUSTOMER_A, cashFolderId: CASH_A}, overrides || {});
  }
  function customerRow(id, name, statementId, category, year) {
    const row = blank(45);
    row[0] = id;
    row[1] = name;
    row[2] = true;
    row[3] = statementId;
    row[5] = CREDIT_TEMPLATE;
    row[7] = INPUT_SHEET;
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
    row[35] = category;
    row[36] = category === 'INDIVIDUAL' ? year : '';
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

    gas.stubs.createSpreadsheet(CREDIT_TEMPLATE, {name: '架空クレカ雛形', sheets: [
      {name: INPUT_SHEET, values: [['h']], maxRows: 20, maxColumns: 5}
    ]});
    gas.stubs.createFolder(CREDIT_PARENT, {name: '架空クレカ雛形置場', fileIds: [CREDIT_TEMPLATE]});

    const templateSheets = opts.templateSheets || [
      {name: INPUT_SHEET,
        values: [['h1', 'h2', 'h3'], ['', '', ''], ['', '', ''], ['', '', '']],
        maxRows: 20, maxColumns: 5},
      {name: '取込用', values: [['取込A', '取込B', '取込C']], maxRows: 10, maxColumns: 5},
      {name: '処理管理', values: [['管理']], maxRows: 10},
      {name: 'AI詳細ログ', values: [['ログ']], maxRows: 10}
    ];
    gas.stubs.createSpreadsheet(CASH_TEMPLATE, {name: '架空現金雛形', sheets: templateSheets});
    gas.stubs.createFolder(CASH_TEMPLATE_PARENT, {name: '架空現金雛形置場', fileIds: [CASH_TEMPLATE]});

    const bookIds = [];
    (opts.cashbookNames || []).forEach((name, index) => {
      const id = 'preexisting-book-' + (index + 1);
      gas.stubs.createSpreadsheet(id, {
        name: name,
        sheets: [{name: INPUT_SHEET, values: [['h']], maxRows: 20, maxColumns: 5}],
        editors: opts.cashbookEditors || []
      });
      bookIds.push(id);
    });
    gas.stubs.createFolder(CASHBOOK_FOLDER, {name: '架空現金出納帳置場', fileIds: bookIds});

    const world = {customers: {}, bookIds: bookIds};
    function addCustomer(key, id, name, category, children) {
      const cust = gas.stubs.createFolder(id, {name: name});
      const acc = gas.stubs.createFolder(id + '-acc', {name: '経費', parentId: cust.id});
      const stmt = gas.stubs.createFolder(id + '-stmt', {name: 'クレカ明細', parentId: acc.id});
      const cashFolders = (children || []).map((child) => gas.stubs.createFolder(child.id, {
        name: child.name, parentId: acc.id
      }));
      world.customers[key] = {id: id, name: name, category: category, folder: cust,
        accounting: acc, statement: stmt, cash: cashFolders};
    }
    addCustomer('a', CUSTOMER_A, NAME_A, 'INDIVIDUAL',
      [{id: CASH_A, name: '現金使用分レシート'}]);
    addCustomer('b', CUSTOMER_B, NAME_B, 'INDIVIDUAL',
      opts.bNoCash ? [] : [{id: CASH_B, name: '現金使用分レシート'}]);
    addCustomer('corp', CUSTOMER_CORP, '架空 法人', 'CORPORATE',
      [{id: CASH_CORP, name: '現金使用分レシート'}]);
    (opts.extraChildren || []).forEach((child) => {
      gas.stubs.createFolder(child.id, {name: child.name, parentId: world.customers.a.accounting.id});
    });

    masterSheet().getRange(2, 1, 3, 45).setValues([
      customerRow(CUSTOMER_A, NAME_A, world.customers.a.statement.id, 'INDIVIDUAL', YEAR),
      customerRow(CUSTOMER_B, NAME_B, world.customers.b.statement.id, 'INDIVIDUAL', YEAR),
      customerRow(CUSTOMER_CORP, '架空 法人', world.customers.corp.statement.id, 'CORPORATE', YEAR)
    ]);

    const seedRows = (opts.seedCashRows || []).map((row) => {
      const padded = row.slice();
      while (padded.length < HEADERS.length) padded.push('');
      return padded;
    });
    if (opts.cashTab !== false) {
      master().insertSheet('現金レシート', {
        values: [HEADERS].concat(seedRows),
        maxRows: 100, maxColumns: 20
      });
    }

    if (opts.profileRaw !== undefined) {
      props().setProperty(PROFILE_KEY, opts.profileRaw);
    } else {
      props().setProperty(PROFILE_KEY, JSON.stringify({
        version: 1, category: 'INDIVIDUAL', templateId: CREDIT_TEMPLATE, columns: {}
      }));
    }
    if (opts.profileCorporate !== undefined) {
      props().setProperty('CUSTOMER_TEMPLATE_PROFILE_CORPORATE', opts.profileCorporate);
    }
    if (!opts.noCashProps) {
      const cashProps = Object.assign({
        CASH_TEMPLATE_INDIVIDUAL_ID: CASH_TEMPLATE,
        CASH_CASHBOOK_FOLDER_ID: CASHBOOK_FOLDER,
        CASH_JOB_RESOURCE: JOB_RESOURCE,
        CASH_SERVICE_ACCOUNT_EMAIL: SERVICE_ACCOUNT,
        CASH_INPUT_SHEET_NAME: INPUT_SHEET
      }, opts.cashProps || {});
      Object.keys(cashProps).forEach((key) => {
        if (cashProps[key] === null) props().deleteProperty(key);
        else props().setProperty(key, cashProps[key]);
      });
    }

    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetDriveOps();
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.resetWriteLog();
    gas.stubs.clearLogs();
    return world;
  }

  function markCashbook(bookId, customerId) {
    gas.stubs.getSpreadsheet(bookId).appProperties = {cashCustomerId: String(customerId)};
  }

  function trashCashbook(bookId) {
    gas.stubs.getSpreadsheet(bookId).trashed = true;
  }

  /** 古い `SpreadsheetApp` の控えを作った後でも、いまの表へ 1 行足す。 */
  function appendCashRow(row) {
    const sheet = cashSheet();
    const padded = row.slice();
    while (padded.length < HEADERS.length) padded.push('');
    sheet.getRange(sheet._lastContentRow() + 1, 1, 1, HEADERS.length).setValues([padded]);
  }

  function resumeRow(customerId, cashFolderId, bookId) {
    appendCashRow([customerId, false, cashFolderId, bookId, YEAR, OWNER,
      '2026-01-01T00:00:00+09:00', '', '', '', '', '', '']);
  }

  function register(world, overrides) {
    return plainCall('registerCashReceipts_', [request(world, overrides)]);
  }

  // cash 1: 準備の不足
  test('cash 1: missing preparation stops before any write', () => {
    const world = setup({noCashProps: true});
    const before = cashValues();
    const auditBefore = auditRows().length;
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_NOT_READY');
    ['CASH_TEMPLATE_INDIVIDUAL_ID', 'CASH_CASHBOOK_FOLDER_ID', 'CASH_JOB_RESOURCE',
      'CASH_SERVICE_ACCOUNT_EMAIL'].forEach((code) => {
      assert.ok(result.missing.indexOf(code) >= 0, code);
    });
    assert.deepEqual(cashValues(), before);
    assert.equal(auditRows().length, auditBefore);
    assert.equal(copyOps().length, 0);
    assert.equal(String(gas.evaluate('ERROR_CATALOG.CASH_NOT_READY.message')),
      '現金レシートの準備ができていない');
  });

  // cash 2: オーナー以外は拒む
  test('cash 2: every entry rejects a non-owner', () => {
    const world = setup();
    gas.stubs.setActiveUser(OTHER_USER);
    const calls = [
      () => gas.call('registerCashReceipts_', [request(world)]),
      () => gas.call('opsCashResolveFolder', [CUSTOMER_A]),
      () => gas.call('opsRegisterCashReceipts', [CUSTOMER_A, CASH_A])
    ];
    calls.forEach((call) => {
      assert.throws(call, (error) => error && error.name === 'AuthorizationError');
    });
    assert.equal(copyOps().length, 0);
  });

  // cash 3: 要求の形と、直下に無い ID（C14）
  test('cash 3: rejects malformed and non-child folder ids without opening them', () => {
    const world = setup();
    const before = cashValues();
    const cases = [
      {customerId: CUSTOMER_A, cashFolderId: 'short'},
      {customerId: null, cashFolderId: CASH_A},
      {customerId: CUSTOMER_A, cashFolderId: 'outside0001x'}
    ];
    cases.forEach((body) => {
      const result = plainCall('registerCashReceipts_', [body]);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'CASH_FOLDER_OUTSIDE');
    });
    const opened = gas.stubs.getDriveOps().filter((item) => item.op === 'getFolderById')
      .map((item) => String(item.id));
    assert.equal(opened.indexOf('outside0001x'), -1, '要求の ID を直接開いている');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);
  });

  // cash 4: 経費の段の外（C14）
  test('cash 4: rejects a nested folder and a folder outside the accounting stage', () => {
    const world = setup();
    const nested = gas.stubs.createFolder('nested00001x', {name: '1月', parentId: CASH_A});
    const elsewhere = gas.stubs.createFolder('elsewhere01x', {name: '現金使用分'});
    const cases = [nested.id, elsewhere.id];
    cases.forEach((id) => {
      const result = register(world, {cashFolderId: id});
      assert.equal(result.ok, false);
      assert.equal(result.code, 'CASH_FOLDER_OUTSIDE');
    });
    const opened = gas.stubs.getDriveOps().filter((item) => item.op === 'getFolderById')
      .map((item) => String(item.id));
    cases.forEach((id) => assert.equal(opened.indexOf(id), -1));
    assert.equal(copyOps().length, 0);
  });

  // cash 5: 型に当たる子が 0
  test('cash 5: no 現金 child stops with the child names', () => {
    const world = setup({bNoCash: true, extraChildren: []});
    // A の現金フォルダを消せないので、D だけの顧客を作るため B を使う。
    const result = plainCall('opsCashResolveFolder', [CUSTOMER_B]);
    assert.equal(result.status, 'STOPPED');
    assert.equal(result.code, 'CASH_FOLDER_NOT_FOUND');
    assert.deepEqual(result.childNames, ['クレカ明細']);
    assert.equal(JSON.stringify(result).indexOf(CASH_B), -1);
    // D と同じフォルダは使えない。
    const same = register(world, {customerId: CUSTOMER_B,
      cashFolderId: world.customers.b.statement.id});
    assert.equal(same.ok, false);
    assert.equal(same.code, 'CASH_FOLDER_IN_USE');
    assert.equal(copyOps().length, 0);
  });

  // cash 6: 型に当たる子が 1・2・選んだ子
  test('cash 6: one child is ready, two ask, and a picked direct child is accepted', () => {
    let world = setup();
    const ready = plainCall('opsCashResolveFolder', [CUSTOMER_A]);
    assert.equal(ready.status, 'READY');
    assert.equal(ready.name, '現金使用分レシート');
    assert.deepEqual(ready.monthFolders, []);
    assert.equal(JSON.stringify(ready).indexOf(CASH_A), -1);

    world = setup({extraChildren: [{id: CASH_A_2, name: '現金(ポイント等)支払分'}]});
    const choice = plainCall('opsCashResolveFolder', [CUSTOMER_A]);
    assert.equal(choice.status, 'NEED_CHOICE');
    assert.equal(choice.stage, 'cash');
    assert.deepEqual(choice.choices.slice().sort(), ['現金(ポイント等)支払分', '現金使用分レシート']);
    assert.equal(JSON.stringify(choice).indexOf(CASH_A), -1);

    gas.stubs.createFolder(REPLACEMENT, {name: 'レシート置場',
      parentId: world.customers.a.accounting.id});
    const picked = plainCall('opsRegisterCashReceipts', [CUSTOMER_A, REPLACEMENT]);
    assert.equal(picked.ok, true);
    const row = cashRow(CUSTOMER_A);
    assert.equal(row.values[2], REPLACEMENT);
    assert.equal(copyOps().length, 1);
  });

  // cash 7: ほかの顧客が使うフォルダ
  test('cash 7: a folder in use by another customer or equal to D is rejected', () => {
    const world = setup({seedCashRows: [[
      CUSTOMER_B, true, CASH_A, '', YEAR, OWNER, '2026-01-01T00:00:00+09:00',
      '', '', '', '', '', ''
    ]]});
    const resolved = plainCall('opsCashResolveFolder', [CUSTOMER_A]);
    assert.equal(resolved.status, 'STOPPED');
    assert.equal(resolved.code, 'CASH_FOLDER_IN_USE');
    const picked = register(world, {cashFolderId: CASH_A});
    assert.equal(picked.code, 'CASH_FOLDER_IN_USE');
    const sameAsD = register(world, {cashFolderId: world.customers.a.statement.id});
    assert.equal(sameAsD.code, 'CASH_FOLDER_IN_USE');
    assert.equal(copyOps().length, 0);
  });

  // cash 8: 雛形がクレカと同じ（C9）
  test('cash 8: the cash template equal to a credit template stops', () => {
    const world = setup({cashProps: {CASH_TEMPLATE_INDIVIDUAL_ID: CREDIT_TEMPLATE}});
    const before = cashValues();
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_CONFLICT');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);
  });

  // cash 9: 置き場がクレカの雛形の親と同じ（C9）
  test('cash 9: the cashbook folder equal to a credit template parent stops', () => {
    const world = setup({cashProps: {CASH_CASHBOOK_FOLDER_ID: CREDIT_PARENT}});
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_CONFLICT');
    assert.equal(copyOps().length, 0);
  });

  // cash 10: プロファイルが読めない（C9 fail-closed）
  test('cash 10: an unreadable profile stops fail-closed', () => {
    const world = setup({profileRaw: '{not json'});
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_CONFLICT');
    assert.equal(copyOps().length, 0);
  });

  // cash 11: 監査が書けなければ何もしない（C8）
  test('cash 11: a failed audit write means zero writes, copies and shares', () => {
    const world = setup();
    master().deleteSheet(auditSheet());
    const before = cashValues();
    let thrown = null;
    try {
      gas.call('registerCashReceipts_', [request(world)]);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, 'must throw');
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);
    assert.equal(editorAdds().length, 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
  });

  // cash 12: 登録の成功
  test('cash 12: registers one cashbook, one row, and shares only that file', () => {
    const world = setup();
    const result = register(world);
    assert.equal(result.ok, true);
    assert.equal(result.alreadyRegistered, false);
    const row = cashRow(CUSTOMER_A);
    assert.equal(row.values[0], CUSTOMER_A);
    assert.equal(row.values[1], true);
    assert.equal(row.values[2], CASH_A);
    assert.equal(row.values[4], YEAR);
    assert.equal(row.values[5], OWNER);
    assert.ok(String(row.values[6]).length > 0);
    const copies = copyOps();
    assert.equal(copies.length, 1);
    assert.equal(copies[0].name, BOOK_NAME);
    assert.equal(copies[0].sourceId, CASH_TEMPLATE);
    assert.equal(String(row.values[3]), String(copies[0].id));
    assert.ok(folderFileIds(CASHBOOK_FOLDER).indexOf(String(row.values[3])) >= 0);
    assert.deepEqual(editorAdds().map((item) => item.email), [SERVICE_ACCOUNT]);
    assert.equal(String(editorAdds()[0].id), String(row.values[3]),
      '共有したのは D の出納帳ではない');
    assert.equal(auditOf('CASH_REGISTER', 'WEBAPP').length, 1);
    assert.equal(auditOf('CASH_REGISTER', 'SHARE_ADD').length, 1);
    assert.ok(gas.stubs.getSpreadsheet(String(row.values[3])).getSheetByName(INPUT_SHEET));
  });

  // cash 13: 押し直しで 2 冊目を作らない（C10）
  test('cash 13: pressing again reuses the registered cashbook', () => {
    const world = setup();
    const first = register(world);
    assert.equal(first.ok, true);
    const rowsBefore = cashValues().length;
    const second = register(world);
    assert.equal(second.ok, true);
    assert.equal(second.alreadyRegistered, true);
    assert.equal(copyOps().length, 1);
    assert.equal(cashValues().length, rowsBefore);
    assert.equal(editorAdds().length, 1);
  });

  // cash 14: 同じ名前が 2 つ（C10）
  test('cash 14: two files with the same name are ambiguous and are not copied', () => {
    const world = setup({cashbookNames: [BOOK_NAME, BOOK_NAME]});
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASHBOOK_AMBIGUOUS');
    assert.equal(copyOps().length, 0);
    assert.equal(editorAdds().length, 0);
    const row = cashRow(CUSTOMER_A);
    assert.ok(row, 'the progress row is kept for a retry');
    assert.equal(row.values[1], false);
    assert.equal(row.values[3], '');
  });

  // cash 15: C が違う（C10）
  test('cash 15: a different registered folder stops with CASH_ALREADY_REGISTERED', () => {
    const world = setup({seedCashRows: [[
      CUSTOMER_A, false, 'cashOther001x', '', YEAR, OWNER, '2026-01-01T00:00:00+09:00',
      '', '', '', '', '', ''
    ]]});
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_ALREADY_REGISTERED');
    assert.equal(copyOps().length, 0);
  });

  // cash 16: B は D の読み返しの後にだけ true
  test('cash 16: B becomes true only after D was written and read back', () => {
    const world = setup();
    const ops = [];
    const values = gas.context.Sheets.Spreadsheets.Values;
    const realUpdate = values.update;
    const realGet = values.get;
    values.update = function(body, spreadsheetId, a1, options) {
      ops.push({op: 'write', a1: String(a1)});
      return realUpdate.apply(this, arguments);
    };
    values.get = function(spreadsheetId, a1, options) {
      ops.push({op: 'read', a1: String(a1)});
      return realGet.apply(this, arguments);
    };
    let result;
    try {
      result = register(world);
    } finally {
      values.update = realUpdate;
      values.get = realGet;
    }
    assert.equal(result.ok, true);
    const cashWrites = ops.map((item, index) => Object.assign({index: index}, item))
      .filter((item) => item.op === 'write' && item.a1.indexOf('現金レシート') >= 0);
    assert.ok(cashWrites.length >= 3);
    const dWrite = cashWrites.filter((item) => /![CD]2(:D2)?$/.test(item.a1));
    const bWrite = cashWrites.filter((item) => /!B2(:B2)?$/.test(item.a1));
    assert.equal(dWrite.length, 1);
    assert.equal(bWrite.length, 1);
    assert.ok(bWrite[0].index > dWrite[0].index);
    assert.ok(/!B2(:B2)?$/.test(cashWrites[cashWrites.length - 1].a1));
    const dRead = ops.map((item, index) => Object.assign({index: index}, item))
      .filter((item) => item.op === 'read' && /!D2(:D2)?$/.test(item.a1));
    assert.ok(dRead.some((item) => item.index > dWrite[0].index && item.index < bWrite[0].index),
      'D の読み返しが B の前に無い');
  });

  // cash 17: RAW
  test('cash 17: every write to the cash tab uses RAW', () => {
    const world = setup();
    const seen = [];
    gas.stubs.onValuesUpdate((body, spreadsheetId, a1, options) => {
      if (String(a1).indexOf('現金レシート') >= 0) seen.push(String(options.valueInputOption));
    });
    try {
      const result = register(world);
      assert.equal(result.ok, true);
    } finally {
      gas.stubs.onValuesUpdate(null);
    }
    assert.ok(seen.length > 0);
    seen.forEach((value) => assert.equal(value, 'RAW'));
  });

  // cash 18: 顧客マスターを書かない（C12）
  test('cash 18: registration writes no cell of the customer master', () => {
    const world = setup();
    const before = plain(masterSheet().getDataRange().getValues());
    const result = register(world);
    assert.equal(result.ok, true);
    assert.deepEqual(plain(masterSheet().getDataRange().getValues()), before);
    const written = gas.stubs.getWriteLog()
      .filter((item) => item.sheetName === '顧客マスター');
    assert.deepEqual(written, []);
    assert.equal(gas.call('registrationTemplateGuard_', [CREDIT_TEMPLATE]),
      'TEMPLATE_DIRECT_WRITE');
  });

  // cash 19: 見出しの違うタブ
  test('cash 19: a tab with different headers stops with CASH_TAB_INVALID', () => {
    const world = setup();
    cashSheet().getRange(1, 1).setValue('顧客');
    const before = cashValues();
    const auditBefore = auditRows().length;
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TAB_INVALID');
    assert.deepEqual(cashValues(), before);
    assert.equal(auditRows().length, auditBefore);
    assert.equal(copyOps().length, 0);
  });

  // cash 20: タブが無い
  test('cash 20: a missing cash tab stops with CASH_TAB_INVALID', () => {
    const world = setup({cashTab: false});
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TAB_INVALID');
    assert.equal(copyOps().length, 0);
  });

  // cash 21〜23: 雛形に記録が残っている（C15）
  test('cash 21: a data row in 処理管理 stops the copy', () => {
    const world = setup();
    templateSheet('処理管理').getRange(2, 1).setValue('残り');
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_NOT_CLEAN');
    assert.equal(copyOps().length, 0);
    assert.equal(cashRow(CUSTOMER_A), null);
  });

  test('cash 22: a data row in AI詳細ログ stops the copy', () => {
    const world = setup();
    templateSheet('AI詳細ログ').getRange(2, 1).setValue('残り');
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_NOT_CLEAN');
    assert.equal(copyOps().length, 0);
  });

  test('cash 23: a data row in the input tab from row 5 stops the copy', () => {
    const world = setup();
    templateSheet(INPUT_SHEET).getRange(5, 1).setValue('残り');
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_NOT_CLEAN');
    assert.equal(copyOps().length, 0);
  });

  // cash 24: 法人は拒む
  test('cash 24: corporate customers are rejected', () => {
    const world = setup();
    const result = register(world, {customerId: CUSTOMER_CORP, cashFolderId: CASH_CORP});
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_CORPORATE_UNSUPPORTED');
    assert.equal(copyOps().length, 0);
  });

  // cash 25: 途中で止まった登録の続き（D 空）
  test('cash 25: a retry with D empty reuses the row and creates one cashbook', () => {
    const world = setup({seedCashRows: [[
      CUSTOMER_A, false, CASH_A, '', YEAR, OWNER, '2026-01-01T00:00:00+09:00',
      '', '', '', '', '', ''
    ]]});
    const rowsBefore = cashValues().length;
    const result = register(world);
    assert.equal(result.ok, true);
    assert.equal(copyOps().length, 1);
    assert.equal(cashValues().length, rowsBefore);
    const row = cashRow(CUSTOMER_A);
    assert.equal(row.values[1], true);
    assert.equal(row.values[2], CASH_A);
    assert.equal(row.values[3], String(copyOps()[0].id));
    // D を失った再送（前の実行が D を書く前に落ちた形）でも、置き場の 1 冊を使う。
    const createdId = row.values[3];
    cashSheet().getRange(row.rowNumber, 2).setValue(false);
    cashSheet().getRange(row.rowNumber, 4).setValue('');
    const again = register(world);
    assert.equal(again.ok, true);
    assert.equal(copyOps().length, 1);
    const reused = cashRow(CUSTOMER_A);
    assert.equal(reused.values[3], createdId);
    assert.equal(reused.values[1], true);
  });

  // cash 26: 途中で止まった登録の続き（D あり）
  test('cash 26: a retry with D filled copies nothing and finishes sharing', () => {
    const world = setup({cashbookNames: [BOOK_NAME], cashbookEditors: []});
    const bookId = world.bookIds[0];
    markCashbook(bookId, CUSTOMER_A);
    setupRowD(world, bookId);
    const result = register(world);
    assert.equal(result.ok, true);
    assert.equal(copyOps().length, 0);
    assert.equal(editorAdds().length, 1);
    const row = cashRow(CUSTOMER_A);
    assert.equal(row.values[3], bookId);
    assert.equal(row.values[1], true);
  });

  function setupRowD(world, bookId) {
    // setup の後に 1 行だけ足す（既存の行の続きを模す）。
    const sheet = cashSheet();
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, HEADERS.length).setValues([[
      CUSTOMER_A, false, CASH_A, bookId, YEAR, OWNER, '2026-01-01T00:00:00+09:00',
      '', '', '', '', '', ''
    ]]);
  }

  // cash 27: 共有が既にある
  test('cash 27: an existing service-account editor is not added again', () => {
    const world = setup({cashbookNames: [BOOK_NAME], cashbookEditors: [SERVICE_ACCOUNT]});
    const bookId = world.bookIds[0];
    markCashbook(bookId, CUSTOMER_A);
    setupRowD(world, bookId);
    const result = register(world);
    assert.equal(result.ok, true);
    assert.equal(editorAdds().length, 0);
    assert.equal(auditOf('CASH_REGISTER', 'SHARE_ADD').length, 0);
    assert.equal(auditOf('CASH_REGISTER', 'WEBAPP').length, 1);
    assert.equal(cashRow(CUSTOMER_A).values[1], true);
  });

  // cash 28: 共有の前の監査
  test('cash 28: the SHARE_ADD audit row is written before the editor is added', () => {
    const world = setup();
    const realGetFile = gas.context.DriveApp.getFileById;
    const events = [];
    gas.context.DriveApp.getFileById = function(id) {
      const file = realGetFile.apply(this, arguments);
      if (file && typeof file.addEditor === 'function' && !file.__cashWrapped) {
        const realAdd = file.addEditor.bind(file);
        file.addEditor = function(email) {
          events.push({shareAudits: auditOf('CASH_REGISTER', 'SHARE_ADD').length});
          return realAdd(email);
        };
        file.__cashWrapped = true;
      }
      return file;
    };
    let result;
    try {
      result = register(world);
    } finally {
      gas.context.DriveApp.getFileById = realGetFile;
    }
    assert.equal(result.ok, true);
    assert.equal(events.length, 1);
    assert.ok(events[0].shareAudits >= 1, '共有の前に監査が無い');
  });

  // cash 29: 共有できない
  test('cash 29: a failed share stops with CASHBOOK_SHARE_FAILED and B stays false', () => {
    const world = setup();
    const realGetFile = gas.context.DriveApp.getFileById;
    gas.context.DriveApp.getFileById = function(id) {
      const file = realGetFile.apply(this, arguments);
      if (file && typeof file.addEditor === 'function') {
        file.addEditor = function() { throw new Error('share denied'); };
      }
      return file;
    };
    let result;
    try {
      result = register(world);
    } finally {
      gas.context.DriveApp.getFileById = realGetFile;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASHBOOK_SHARE_FAILED');
    const row = cashRow(CUSTOMER_A);
    assert.ok(row);
    assert.equal(row.values[1], false);
    assert.equal(copyOps().length, 1);
  });

  function prepareOptions() {
    return {
      templateId: CASH_TEMPLATE,
      cashbookFolderId: CASHBOOK_FOLDER,
      jobResource: JOB_RESOURCE,
      serviceAccountEmail: SERVICE_ACCOUNT,
      inputSheetName: INPUT_SHEET
    };
  }

  // cash 30: 準備の apply は CONFLICT があれば 0 書き込み
  test('cash 30: prepare apply writes nothing when there is a conflict', () => {
    setup({cashTab: false, noCashProps: true});
    const options = prepareOptions();
    options.templateId = CREDIT_TEMPLATE;
    const result = plainCall('opsPrepareCashReceipts', [options, true]);
    assert.equal(result.applied, false);
    assert.equal(result.stoppedBy, 'CASH_TEMPLATE_CONFLICT');
    assert.equal(cashSheet(), null);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditOf('CASH_PREPARE').length, 0);
  });

  // cash 31: 準備の apply 成功
  test('cash 31: prepare apply sets the properties and creates the tab', () => {
    setup({cashTab: false, noCashProps: true});
    const result = plainCall('opsPrepareCashReceipts', [prepareOptions(), true]);
    assert.equal(result.stoppedBy, null);
    assert.equal(result.applied, true);
    assert.equal(result.plan.tab, 'CREATE');
    assert.equal(result.tab.state, 'EXISTS');
    assert.ok(cashSheet(), 'the tab is created');
    assert.deepEqual(plain(cashSheet().getDataRange().getValues()[0]), HEADERS);
    const stored = props().getProperties();
    assert.equal(stored.CASH_TEMPLATE_INDIVIDUAL_ID, CASH_TEMPLATE);
    assert.equal(stored.CASH_CASHBOOK_FOLDER_ID, CASHBOOK_FOLDER);
    assert.equal(stored.CASH_JOB_RESOURCE, JOB_RESOURCE);
    assert.equal(stored.CASH_SERVICE_ACCOUNT_EMAIL, SERVICE_ACCOUNT);
    assert.equal(stored.CASH_INPUT_SHEET_NAME, INPUT_SHEET);
    assert.equal(auditOf('CASH_PREPARE').length, 1);
    const text = JSON.stringify(result);
    [CASH_TEMPLATE, CASHBOOK_FOLDER, SERVICE_ACCOUNT, JOB_RESOURCE, MASTER]
      .forEach((secret) => assert.equal(text.indexOf(secret), -1, secret));
  });

  // cash 32: 準備の報告
  test('cash 32: the read-only preparation report has the required shape', () => {
    setup({cashTab: false, noCashProps: true});
    const result = plainCall('opsPrepareCashReceipts', [prepareOptions(), false]);
    assert.equal(result.applied, false);
    assert.equal(result.stoppedBy, null);
    assert.equal(result.tab.state, 'CREATE');
    assert.equal(result.template.readable, true);
    assert.equal(result.template.name, '架空現金雛形');
    assert.deepEqual(result.template.tabs.slice().sort(),
      ['AI詳細ログ', '入力用', '取込用', '処理管理'].sort());
    assert.equal(result.template.takeInColumnCount, 3);
    assert.equal(result.template.clean, true);
    assert.deepEqual(result.template.logRows, {'処理管理': 0, 'AI詳細ログ': 0});
    assert.equal(result.template.inputRows, 0);
    assert.equal(result.cashbookFolder.readable, true);
    assert.equal(result.cashbookFolder.fileCount, 0);
    assert.equal(result.sharing.folderHasServiceAccount, false);
    assert.equal(result.sharing.templateHasServiceAccount, false);
    assert.equal(result.conflicts.profileReadable, true);
    assert.equal(result.conflicts.templateMatchesCreditTemplate, false);
    assert.equal(result.conflicts.templateParentMatchesFolder, false);
    assert.equal(result.jobResource.shapeOk, true);
    assert.equal(result.plan.template, 'SET');
    assert.equal(result.plan.cashbookFolder, 'SET');
    assert.equal(result.plan.jobResource, 'SET');
    assert.equal(result.plan.serviceAccount, 'SET');
    assert.equal(result.plan.inputSheetName, 'SET');
    assert.ok(result.manualChecks.indexOf('SAME_FOLDER_IN_MENU_MASTER') >= 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(cashSheet(), null);
  });

  // cash 33: 準備は C15 で止まる
  test('cash 33: prepare apply writes nothing when the template is not clean', () => {
    setup({cashTab: false, noCashProps: true, templateSheets: [
      {name: INPUT_SHEET,
        values: [['h1'], ['', ''], ['', ''], ['', ''], ['残り', '', '']],
        maxRows: 20, maxColumns: 5},
      {name: '取込用', values: [['取込A']], maxRows: 10, maxColumns: 5},
      {name: '処理管理', values: [['管理']], maxRows: 10},
      {name: 'AI詳細ログ', values: [['ログ']], maxRows: 10}
    ]});
    const result = plainCall('opsPrepareCashReceipts', [prepareOptions(), true]);
    assert.equal(result.applied, false);
    assert.equal(result.stoppedBy, 'CASH_TEMPLATE_NOT_CLEAN');
    assert.equal(cashSheet(), null);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditOf('CASH_PREPARE').length, 0);
  });

  // cash 34: 共有の前の監査が書けなければ共有しない（C8・K12）
  test('cash 34: a failed SHARE_ADD audit means no share and B stays false', () => {
    const world = setup({cashbookNames: [BOOK_NAME], cashbookEditors: []});
    const bookId = world.bookIds[0];
    markCashbook(bookId, CUSTOMER_A);
    setupRowD(world, bookId);
    const realAppend = gas.context.appendAuditRowsUnlocked_;
    gas.context.appendAuditRowsUnlocked_ = function(entries) {
      if (entries && entries[0] && String(entries[0].reason) === 'SHARE_ADD') {
        throw new Error('audit denied');
      }
      return realAppend.apply(this, arguments);
    };
    let thrown = null;
    try {
      gas.call('registerCashReceipts_', [request(world)]);
    } catch (error) {
      thrown = error;
    } finally {
      gas.context.appendAuditRowsUnlocked_ = realAppend;
    }
    assert.ok(thrown, 'must throw');
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.equal(editorAdds().length, 0);
    const row = cashRow(CUSTOMER_A);
    assert.equal(row.values[1], false);
    assert.equal(row.values[3], bookId);
  });

  // cash 35: 顧客マスター F 列のどれかと同じ（C9）
  test('cash 35: the cash template equal to a customer master column F stops', () => {
    const world = setup({profileRaw: ''});
    masterSheet().getRange(2, 6, 3, 1).setValues([[CASH_TEMPLATE], [''], ['']]);
    const before = cashValues();
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_CONFLICT');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);
  });

  // cash 36: 法人のプロファイルが読めない（C9 fail-closed）
  test('cash 36: an unreadable corporate profile also stops fail-closed', () => {
    const world = setup({profileCorporate: '{not json'});
    const before = cashValues();
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_CONFLICT');
    assert.deepEqual(cashValues(), before);
    assert.equal(copyOps().length, 0);
  });

  // cash 37: 準備の監査が書けなければプロパティもタブも書かない（C8）
  test('cash 37: a failed prepare audit writes no property and no tab', () => {
    setup({cashTab: false, noCashProps: true});
    master().deleteSheet(auditSheet());
    let thrown = null;
    try {
      gas.call('opsPrepareCashReceipts', [prepareOptions(), true]);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, 'must throw');
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.equal(cashSheet(), null);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
  });

  // cash 38: ロックの前の SpreadsheetApp の読みが古くても、ほかの顧客の行を上書きしない
  test('cash 38: a stale pre-lock read does not overwrite another customer row', () => {
    const world = setup();
    gas.stubs.setStaleSpreadsheetAppSnapshot(MASTER, '現金レシート');
    appendCashRow([CUSTOMER_B, false, CASH_B, '', YEAR, OWNER,
      '2026-01-01T00:00:00+09:00', '', '', '', '', '', '']);
    const result = register(world);
    gas.stubs.clearStaleSpreadsheetAppSnapshot();
    assert.equal(result.ok, true);
    const rows = cashValues();
    assert.equal(rows.length, 3);
    assert.equal(rows[1][0], CUSTOMER_B);
    assert.equal(rows[2][0], CUSTOMER_A);
    assert.equal(copyOps().length, 1);
  });

  // cash 39: 同じ顧客の行が古い読みで見えなくても、2 行目も 2 冊目も作らない
  test('cash 39: a stale read of the own row creates no second row or cashbook', () => {
    const world = setup({cashbookNames: [BOOK_NAME]});
    const bookId = world.bookIds[0];
    markCashbook(bookId, CUSTOMER_A);
    gas.stubs.setStaleSpreadsheetAppSnapshot(MASTER, '現金レシート');
    appendCashRow([CUSTOMER_A, true, CASH_A, bookId, YEAR, OWNER,
      '2026-01-01T00:00:00+09:00', '', '', '', '', '', '']);
    const result = register(world);
    gas.stubs.clearStaleSpreadsheetAppSnapshot();
    assert.equal(result.ok, true);
    assert.equal(result.alreadyRegistered, true);
    assert.equal(copyOps().length, 0);
    assert.equal(editorAdds().length, 0);
    assert.equal(cashValues().length, 2);
    assert.equal(String(cashRow(CUSTOMER_A).values[3]), String(bookId));
  });

  // cash 40: ロックの中でほかの顧客が同じフォルダを取っていたら 0 書き込み
  test('cash 40: an in-lock folder conflict writes nothing', () => {
    const world = setup();
    gas.stubs.setStaleSpreadsheetAppSnapshot(MASTER, '現金レシート');
    appendCashRow([CUSTOMER_B, false, CASH_A, '', YEAR, OWNER,
      '2026-01-01T00:00:00+09:00', '', '', '', '', '', '']);
    const auditBefore = auditRows().length;
    const writesBefore = gas.stubs.getWriteLog().length;
    const result = register(world);
    gas.stubs.clearStaleSpreadsheetAppSnapshot();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_FOLDER_IN_USE');
    assert.equal(auditRows().length, auditBefore);
    assert.equal(gas.stubs.getWriteLog().length, writesBefore);
    assert.equal(cashRow(CUSTOMER_A), null);
    assert.equal(copyOps().length, 0);
    assert.equal(editorAdds().length, 0);
  });

  // cash 41: ごみ箱の同じ名前は数えない
  test('cash 41: a trashed same-name file is not counted', () => {
    const world = setup({cashbookNames: [BOOK_NAME]});
    const trashedId = world.bookIds[0];
    trashCashbook(trashedId);
    const result = register(world);
    assert.equal(result.ok, true);
    assert.equal(copyOps().length, 1);
    const row = cashRow(CUSTOMER_A);
    assert.notEqual(String(row.values[3]), String(trashedId));
    assert.equal(gas.stubs.getSpreadsheet(trashedId).trashed, true);
  });

  // cash 42: 印の無い同じ名前は CASHBOOK_AMBIGUOUS
  test('cash 42: an unmarked same-name file is ambiguous', () => {
    const world = setup({cashbookNames: [BOOK_NAME]});
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASHBOOK_AMBIGUOUS');
    assert.equal(copyOps().length, 0);
    const row = cashRow(CUSTOMER_A);
    assert.ok(row);
    assert.equal(row.values[1], false);
  });

  // cash 43: 別の顧客の印も同じ
  test('cash 43: a same-name file marked for another customer is ambiguous', () => {
    const world = setup({cashbookNames: [BOOK_NAME]});
    markCashbook(world.bookIds[0], CUSTOMER_B);
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASHBOOK_AMBIGUOUS');
    assert.equal(copyOps().length, 0);
  });

  // cash 44: 写しに印が付く
  test('cash 44: the copy carries this customer marker', () => {
    const world = setup();
    const result = register(world);
    assert.equal(result.ok, true);
    const bookId = String(cashRow(CUSTOMER_A).values[3]);
    assert.equal(gas.stubs.getSpreadsheet(bookId).appProperties.cashCustomerId, CUSTOMER_A);
    const listing = gas.context.Drive.Files.list({q: "'" + CASHBOOK_FOLDER + "' in parents"});
    const listed = listing.files.filter((item) => String(item.id) === bookId)[0];
    assert.ok(listed);
    assert.equal(listed.appProperties.cashCustomerId, CUSTOMER_A);
  });

  // cash 45: 監査の後の失敗で WEBAPP_FAILED の 1 行
  test('cash 45: a failure after the audit writes one WEBAPP_FAILED row', () => {
    const world = setup();
    const realCopy = gas.context.Drive.Files.copy;
    gas.context.Drive.Files.copy = function() { throw new Error('copy denied'); };
    let result;
    try {
      result = register(world);
    } finally {
      gas.context.Drive.Files.copy = realCopy;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASHBOOK_COPY_FAILED');
    assert.equal(auditOf('CASH_REGISTER', 'WEBAPP').length, 1);
    assert.equal(auditOf('CASH_REGISTER', 'WEBAPP_FAILED').length, 1);
    assert.equal(cashRow(CUSTOMER_A).values[1], false);
  });

  // cash 46: alreadyRegistered は監査も書き込みも 0
  test('cash 46: alreadyRegistered writes no audit and no cell', () => {
    const world = setup();
    assert.equal(register(world).ok, true);
    const auditBefore = auditRows().length;
    const writesBefore = gas.stubs.getWriteLog().length;
    const second = register(world);
    assert.equal(second.ok, true);
    assert.equal(second.alreadyRegistered, true);
    assert.equal(auditRows().length, auditBefore);
    assert.equal(gas.stubs.getWriteLog().length, writesBefore);
    assert.equal(copyOps().length, 1);
    assert.equal(editorAdds().length, 1);
  });

  // cash 47: 写しが失敗しても、押し直しで 1 冊
  test('cash 47: a copy failure leaves one cashbook after pressing again', () => {
    const world = setup();
    const realCopy = gas.context.Drive.Files.copy;
    let failedOnce = false;
    gas.context.Drive.Files.copy = function() {
      if (!failedOnce) { failedOnce = true; throw new Error('copy denied'); }
      return realCopy.apply(this, arguments);
    };
    let first;
    try {
      first = register(world);
    } finally {
      gas.context.Drive.Files.copy = realCopy;
    }
    assert.equal(first.ok, false);
    assert.equal(first.code, 'CASHBOOK_COPY_FAILED');
    assert.equal(cashRow(CUSTOMER_A).values[1], false);
    const second = register(world);
    assert.equal(second.ok, true);
    assert.equal(copyOps().length, 1);
    const row = cashRow(CUSTOMER_A);
    assert.equal(row.values[1], true);
    assert.ok(String(row.values[3]).length > 0);
  });

  // cash 48: 雛形で止まったとき行が残らない
  test('cash 48: a template stop leaves no progress row', () => {
    const world = setup();
    templateSheet('処理管理').getRange(2, 1).setValue('残り');
    const auditBefore = auditRows().length;
    const writesBefore = gas.stubs.getWriteLog().length;
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_TEMPLATE_NOT_CLEAN');
    assert.equal(cashRow(CUSTOMER_A), null);
    assert.equal(auditRows().length, auditBefore);
    assert.equal(gas.stubs.getWriteLog().length, writesBefore);
    assert.equal(copyOps().length, 0);
  });

  // cash 49: 途中で止まった登録の続き（D あり）でも印を確かめる
  test('cash 49: a resume with an unmarked same-name file is ambiguous', () => {
    const world = setup({cashbookNames: [BOOK_NAME]});
    const bookId = world.bookIds[0];
    resumeRow(CUSTOMER_A, CASH_A, bookId);
    const result = register(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASHBOOK_AMBIGUOUS');
    assert.equal(copyOps().length, 0);
    assert.equal(editorAdds().length, 0);
    const row = cashRow(CUSTOMER_A);
    assert.equal(row.values[1], false);
    assert.equal(String(row.values[3]), String(bookId));
  });

  // cash 50: NEED_CHOICE は CASH_FOLDER_CHOICE を返す
  test('cash 50: ops registration returns CASH_FOLDER_CHOICE for NEED_CHOICE', () => {
    setup({extraChildren: [{id: CASH_A_2, name: '現金予備レシート'}]});
    const result = plainCall('opsRegisterCashReceipts', [CUSTOMER_A, '']);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CASH_FOLDER_CHOICE');
    assert.deepEqual(result.choices.slice().sort(),
      ['現金使用分レシート', '現金予備レシート'].sort());
    assert.equal(copyOps().length, 0);
    assert.equal(auditRows().length, 0);
  });

  // cash 51: 書いた後に同じ顧客の行が 2 つあれば WRITE_VERIFY_FAILED（A:A の確かめ）
  test('cash 51: a second row for the customer after the write fails verification', () => {
    const world = setup();
    let injected = false;
    gas.stubs.onValuesUpdate((body, spreadsheetId, a1) => {
      const match = /!A(\d+):M\d+$/.exec(String(a1));
      if (injected || !match || String(a1).indexOf('現金レシート') < 0) return;
      injected = true;
      const row = Number(match[1]) + 1;
      cashSheet().getRange(row, 1, 1, HEADERS.length).setValues([[
        CUSTOMER_A, false, CASH_A, '', YEAR, OWNER, '2026-01-01T00:00:00+09:00',
        '', '', '', '', '', ''
      ]]);
    });
    let result;
    try {
      result = register(world);
    } finally {
      gas.stubs.onValuesUpdate(null);
    }
    assert.equal(injected, true);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'WRITE_VERIFY_FAILED');
    assert.equal(copyOps().length, 0);
  });

  // cash 52: D が空でも、印のある出納帳は汚れた雛形から引き継ぐ（§5.9 の 5）
  test('cash 52: a retry with D empty inherits a marked cashbook despite a dirty template', () => {
    const world = setup({
      cashbookNames: [BOOK_NAME],
      templateSheets: [
        {name: INPUT_SHEET, values: [['h1'], ['', ''], ['', ''], ['', '']],
          maxRows: 20, maxColumns: 5},
        {name: '取込用', values: [['取込A']], maxRows: 10, maxColumns: 5},
        {name: '処理管理', values: [['管理'], ['残り']], maxRows: 10},
        {name: 'AI詳細ログ', values: [['ログ']], maxRows: 10}
      ]
    });
    const bookId = world.bookIds[0];
    markCashbook(bookId, CUSTOMER_A);
    appendCashRow([CUSTOMER_A, false, CASH_A, '', YEAR, OWNER, '2026-01-01T00:00:00+09:00',
      '', '', '', '', '', '']);
    const result = register(world);
    assert.equal(result.ok, true);
    assert.equal(copyOps().length, 0);
    assert.equal(editorAdds().length, 1);
    const row = cashRow(CUSTOMER_A);
    assert.equal(String(row.values[3]), String(bookId));
    assert.equal(row.values[1], true);
  });

  // cash 53: 準備の見出しの読み返しが合わないときは早く戻る（§5.9 の 5）
  test('cash 53: prepare stops early when the header readback does not match', () => {
    setup({cashTab: false, noCashProps: true});
    const values = gas.context.Sheets.Spreadsheets.Values;
    const realUpdate = values.update;
    values.update = function(body, spreadsheetId, a1, options) {
      if (String(a1).indexOf('!A1:M1') >= 0) return {updatedCells: 13};
      return realUpdate.apply(this, arguments);
    };
    let result;
    try {
      result = plainCall('opsPrepareCashReceipts', [prepareOptions(), true]);
    } finally {
      values.update = realUpdate;
    }
    assert.equal(result.applied, false);
    assert.equal(result.stoppedBy, 'CASH_TAB_INVALID');
    assert.equal(result.tab.headerMatches, false);
    assert.equal(result.changes, 1);
    assert.ok(cashSheet(), 'the tab itself remains for a retry');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
  });

  // cash 54: 今ある全部空のタブは CREATE として見出しを書く（§6.9 の 4・10(h)）
  test('cash 54: prepare treats a readable all-empty tab as CREATE and writes headers', () => {
    setup({cashTab: false, noCashProps: true});
    master().insertSheet('現金レシート', {maxRows: 50, maxColumns: 20});
    const result = plainCall('opsPrepareCashReceipts', [prepareOptions(), true]);
    assert.equal(result.stoppedBy, null);
    assert.equal(result.plan.tab, 'CREATE');
    assert.equal(result.tab.state, 'EXISTS');
    assert.equal(result.applied, true);
    assert.deepEqual(plain(cashSheet().getDataRange().getValues()[0]), HEADERS);
    assert.equal(auditOf('CASH_PREPARE').length, 1);
  });

  // cash 55: 読めないタブは INVALID。見出しを書かない（§6.9 の 4・10(h)・安全の条件 6）
  test('cash 55: prepare never writes a header over a tab it could not read', () => {
    setup({cashTab: false, noCashProps: true});
    const sheet = master().insertSheet('現金レシート', {maxRows: 50, maxColumns: 20});
    const realGetDataRange = sheet.getDataRange.bind(sheet);
    sheet.getDataRange = function() { throw new Error('read denied'); };
    let result;
    try {
      result = plainCall('opsPrepareCashReceipts', [prepareOptions(), true]);
    } finally {
      sheet.getDataRange = realGetDataRange;
    }
    assert.equal(result.applied, false);
    assert.equal(result.plan.tab, 'INVALID');
    assert.equal(result.tab.state, 'INVALID');
    assert.equal(result.stoppedBy, 'CASH_TAB_INVALID');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditOf('CASH_PREPARE').length, 0);
    assert.deepEqual(plain(sheet.getDataRange().getValues()[0]), ['']);
  });

  // cash 56: 値のあるタブは INVALID。見出しを書かない（安全の条件 6）
  test('cash 56: prepare never writes a header over a tab that has any value', () => {
    setup({cashTab: false, noCashProps: true});
    const sheet = master().insertSheet('現金レシート', {maxRows: 50, maxColumns: 20});
    sheet.getRange(3, 1).setValue('残り');
    const before = plain(sheet.getDataRange().getValues());
    const result = plainCall('opsPrepareCashReceipts', [prepareOptions(), true]);
    assert.equal(result.applied, false);
    assert.equal(result.plan.tab, 'INVALID');
    assert.equal(result.tab.state, 'INVALID');
    assert.equal(result.stoppedBy, 'CASH_TAB_INVALID');
    assert.deepEqual(plain(sheet.getDataRange().getValues()), before);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditOf('CASH_PREPARE').length, 0);
  });
};
