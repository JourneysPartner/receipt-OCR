'use strict';

/**
 * 管理者がカードの明細ファイルを「取り込み直す」サーバー部品（仕様 §7 の T1〜T31）。
 * 材料はすべて架空の表だけで作る。`test/fixtures/` は読まない。
 */
module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const blank = (length) => Array(length).fill('');
  const call = (name, args = []) => {
    const result = gas.call(name, args);
    return result === undefined ? undefined : plain(result);
  };
  const evaluate = (source) => gas.evaluate(source);

  function withMocks(overrides, fn) {
    const saved = {};
    Object.keys(overrides).forEach((name) => {
      saved[name] = gas.context[name];
      gas.context[name] = overrides[name];
    });
    try {
      return fn();
    } finally {
      Object.keys(saved).forEach((name) => { gas.context[name] = saved[name]; });
    }
  }

  function caught(fn) {
    try {
      fn();
    } catch (error) {
      return error;
    }
    assert.fail('expected the call to throw');
  }

  const TXA = 'TX_RI_A_0001';
  const TXB = 'TX_RI_B_0002';
  const FILE_NAME = '明細_テスト.csv';
  const PREFIXED_NAME = '【処理中】' + FILE_NAME;
  const DICT_PARTNER = '株式会社架空';

  function master() { return gas.stubs.getSpreadsheet('master'); }
  function masterSheet(name) { return master().getSheetByName(name); }
  function destSpreadsheet(id) { return gas.stubs.getSpreadsheet(id || 'dest1'); }
  function destSheet(id, name) {
    return destSpreadsheet(id).getSheetByName(name || '入力用シート');
  }
  function txidxSpreadsheet() { return gas.stubs.getSpreadsheet('txidx'); }

  function sheetValues(sheet) {
    const lastRow = sheet.getLastRow();
    const lastColumn = sheet.getLastColumn();
    if (lastRow < 1 || lastColumn < 1) return [];
    return plain(sheet.getRange(1, 1, lastRow, lastColumn).getValues());
  }

  function cell(sheet, row, column) {
    return plain(sheet.getRange(row, column).getValue());
  }

  function headerRow(width, label) {
    const row = blank(width);
    row[0] = label;
    return row;
  }

  function scriptProps() {
    return Object.assign({}, gas.context.PropertiesService.getScriptProperties().getProperties());
  }

  function setProperty(key, value) {
    gas.context.PropertiesService.getScriptProperties().setProperty(String(key), String(value));
  }

  function clearProperty(key) {
    gas.context.PropertiesService.getScriptProperties().deleteProperty(String(key));
  }

  function markerKey(fileId) { return 'CARD_REIMPORT_PENDING:' + fileId; }
  function readMarkerRaw(fileId) {
    return gas.context.PropertiesService.getScriptProperties().getProperty(markerKey(fileId));
  }
  function setMarkerRaw(fileId, value) {
    setProperty(markerKey(fileId), typeof value === 'string' ? value : JSON.stringify(value));
  }

  function addAuditSeed() {
    gas.call('appendAudit', [{
      type: 'SEED', actor: 'owner@example.com', targetType: 'LOG',
      targetId: 'seed', customerId: 'C001', after: {seed: true}
    }]);
  }

  /**
   * 直接組み立てるテスト用のマスター・顧客・転記先・ファイル。
   * 実際の取込は通さない（T4 だけ別の実取込の世界を使う）。
   */
  function setupDirect(options = {}) {
    gas.stubs.reset();
    const txRows = options.txRows || 20;
    const auditRows = options.auditRows || Math.max(40, txRows + 10);
    const reviewRows = options.reviewRows || 40;
    const destRows = options.destRows || 30;
    const destId = options.destId || 'dest1';
    const destSheetName = options.destSheetName || '入力用シート';
    const customerId = options.customerId || 'C001';
    const fileId = options.fileId || 'file1';

    const destHeader = blank(10);
    Object.assign(destHeader, {0: '', 1: '利用日', 2: '取引先', 3: '使用用途', 4: '店名',
      5: '金額', 6: '内部ID', 7: '相手税区分', 8: '収入', 9: '相手科目'});
    gas.stubs.createSpreadsheet(destId, {name: destId, sheets: [
      {name: destSheetName, values: [destHeader], maxRows: destRows, maxColumns: 10},
      {name: '取引先一覧', values: [['取引先', '取引先名'], ['架空ストアA', DICT_PARTNER]],
        maxRows: 10, maxColumns: 2}
    ]});

    gas.stubs.createSpreadsheet('master', {name: 'master', sheets: [
      {name: '顧客マスター', values: [headerRow(45, '顧客ID')], maxRows: 10, maxColumns: 45},
      {name: 'カード形式マスター', values: [headerRow(37, '形式ID')], maxRows: 10, maxColumns: 37},
      {name: '共通取引先一覧', values: [headerRow(6, '取引先ID')], maxRows: 10, maxColumns: 6},
      {name: '顧客別取引先一覧', values: [headerRow(10, '取引先ID')], maxRows: 30, maxColumns: 10},
      {name: '共通取引先辞書', values: [headerRow(18, '辞書ID')], maxRows: 30, maxColumns: 18},
      {name: '顧客別取引先辞書', values: [headerRow(18, '辞書ID')], maxRows: 30, maxColumns: 18},
      {name: 'クレカ処理ログ', values: [headerRow(40, '実行ID')], maxRows: 20, maxColumns: 40},
      {name: 'クレカ取引ログ', values: [headerRow(49, '取引ID完全値')], maxRows: txRows, maxColumns: 49},
      {name: '監査ログ', values: [headerRow(15, '監査ID')], maxRows: auditRows, maxColumns: 15},
      {name: '要確認', values: [headerRow(32, '要確認ID')], maxRows: reviewRows, maxColumns: 32},
      {name: '処理リース', values: [headerRow(10, 'リースID')], maxRows: 20, maxColumns: 10},
      {name: '恒久ファイルインデックス', values: [headerRow(13, 'ファイルID')], maxRows: 10, maxColumns: 13}
    ]});
    gas.stubs.setActiveSpreadsheet('master');
    gas.stubs.setSpreadsheetOwner('master', 'owner@example.com');
    gas.stubs.setActiveUser('owner@example.com');
    gas.call('setMasterSpreadsheetId', ['master']);
    gas.stubs.createSpreadsheet('txidx', {sheets: []});
    gas.stubs.createSpreadsheet('snap', {sheets: []});
    gas.evaluate("SETTINGS.TX_INDEX_SPREADSHEET_ID='txidx';" +
      "SETTINGS.SNAPSHOT_SPREADSHEET_ID='snap';" +
      'SETTINGS.FAULT_INJECTION=null;' +
      'SETTINGS.LEASE_FORCE_RELEASE_MIN_SECONDS=600;' +
      'SETTINGS.HEARTBEAT_TIMEOUT_SECONDS=300;' +
      'SETTINGS.MAX_RENAME_RETRIES=3;' +
      'resetFaultInjectionCache_(); resetApiReadWindow_();' +
      'forgetFileRowNumbers_(); forgetAppendedTxRows_(); forgetRunScopedReads_();');

    addAuditSeed();

    gas.call('registerTestCustomer', [{
      customerId: customerId, customerName: options.customerName || '架空顧客一',
      sourceFolderId: 'root1', destinationSpreadsheetId: destId,
      destinationSheetName: destSheetName, partnerListSheetName: '取引先一覧',
      columns: {B: 2, F: 3, I: 4, K: 5, M: 6, txId: 7, G: 8, L: 9, C: 10},
      headerRow: 1, dataStartRow: 2, rowScanLastColumn: 10,
      rowScanExcludedColumns: [], accountListRange: 'A1:B10',
      reviewers: 'reviewer@example.com', admins: 'owner@example.com',
      customerCategory: options.customerCategory || 'CORPORATE'
    }]);
    gas.stubs.createFile(fileId, {
      name: options.driveName === undefined ? PREFIXED_NAME : options.driveName,
      data: 'dummy', contentType: 'text/csv',
      renameAllowed: options.renameAllowed !== false,
      lastUpdated: new Date(Date.now() - 60 * 60 * 1000)
    });
    gas.stubs.clearLogs();
    gas.stubs.resetPropertyCallCounts();
    return {
      destId: destId, destSheetName: destSheetName, customerId: customerId,
      fileId: fileId, originalFileName: options.originalFileName || PREFIXED_NAME,
      driveName: options.driveName === undefined ? PREFIXED_NAME : options.driveName
    };
  }

  function statePrefix(state) {
    return evaluate('STATE_TO_PREFIX[' + JSON.stringify(String(state)) + ']') || '';
  }

  function seedProcess(world, options = {}) {
    const state = options.state || 'REVIEW_WAIT';
    if (options.withProcess !== false) {
      const processRow = blank(40);
      processRow[0] = options.runId || 'RUN_1';
      processRow[1] = '2026-01-01T00:00:00+09:00';
      processRow[3] = 'owner@example.com';
      processRow[5] = options.processCustomerId === undefined ? world.customerId : options.processCustomerId;
      processRow[6] = '架空顧客一';
      processRow[7] = world.fileId;
      processRow[8] = world.originalFileName;
      processRow[12] = options.submittedContentHash === undefined ? 'submitted-hash-old' : options.submittedContentHash;
      processRow[13] = '';
      processRow[15] = 'fmt1';
      processRow[16] = state;
      processRow[30] = statePrefix(state);
      processRow[31] = options.renameState || 'OK';
      processRow[32] = options.renameRetryCount === undefined ? 0 : options.renameRetryCount;
      masterSheet('クレカ処理ログ').getRange(2, 1, 1, 40).setValues([processRow]);
    }
    if (options.withPermanent !== false) {
      const permanent = blank(13);
      permanent[0] = world.fileId;
      permanent[1] = options.permanentCustomerId === undefined ? world.customerId : options.permanentCustomerId;
      permanent[2] = options.originalFileName === undefined ? world.originalFileName : options.originalFileName;
      permanent[3] = state;
      permanent[4] = 'binary-hash';
      permanent[5] = options.permanentHash === undefined ? 'submitted-hash-old' : options.permanentHash;
      permanent[6] = '3';
      permanent[7] = 'rev1';
      permanent[8] = '2026-01-01T00:00:00+09:00';
      permanent[9] = 'RUN_1';
      permanent[10] = '2026-01-01T00:00:00+09:00';
      permanent[11] = '2026-01-01T00:00:00+09:00';
      masterSheet('恒久ファイルインデックス').getRange(2, 1, 1, 13).setValues([permanent]);
    }
  }

  function setDestRow(rowNumber, fields, destId) {
    const sheet = destSheet(destId);
    const row = blank(10);
    row[0] = fields.a || '';
    row[1] = fields.b === undefined ? '' : fields.b;
    row[2] = fields.f === undefined ? '' : fields.f;
    row[3] = fields.i === undefined ? '' : fields.i;
    row[4] = fields.k === undefined ? '' : fields.k;
    row[5] = fields.m === undefined ? '' : fields.m;
    row[6] = fields.txId === undefined ? '' : fields.txId;
    row[7] = fields.g === undefined ? '' : fields.g;
    row[8] = fields.l === undefined ? '' : fields.l;
    row[9] = fields.c === undefined ? '' : fields.c;
    sheet.getRange(rowNumber, 1, 1, 10).setValues([row]);
  }

  function txRowData(options) {
    const row = blank(49);
    row[0] = options.id;
    row[1] = String(options.id).slice(0, 8);
    row[2] = options.runId || 'RUN_1';
    row[3] = options.customerId === undefined ? 'C001' : options.customerId;
    row[4] = options.fileId === undefined ? 'file1' : options.fileId;
    row[5] = options.sourceSheetName || '入力用シート';
    row[6] = options.sourceRow === undefined ? 2 : options.sourceRow;
    row[7] = 0;
    row[8] = options.formatId || 'fmt1';
    row[9] = options.status || 'COMMITTED';
    row[10] = options.plannedFinalStatus || options.status || 'COMMITTED';
    row[11] = options.partnerResolutionStatus === undefined ? 'RESOLVED_WITH_PARTNER' : options.partnerResolutionStatus;
    row[12] = options.freeeStatus === undefined ? 'NOT_IMPORTED' : options.freeeStatus;
    row[14] = options.date || '2025-12-10';
    row[15] = options.merchant || '架空ストアA';
    row[16] = options.amount === undefined ? 1000 : options.amount;
    row[17] = options.purpose || '仕入れ';
    const planned = options.planned || {};
    row[18] = planned.b === undefined ? '2025-12-10' : planned.b;
    row[19] = planned.f === undefined ? DICT_PARTNER : planned.f;
    row[20] = planned.i === undefined ? '仕入れ' : planned.i;
    row[21] = planned.k === undefined ? (options.merchant || '架空ストアA') : planned.k;
    row[22] = planned.m === undefined ? (options.amount === undefined ? 1000 : options.amount) : planned.m;
    const verified = options.verified;
    const keys = ['b', 'f', 'i', 'k', 'm'];
    keys.forEach((key, index) => {
      let value;
      if (verified && Object.prototype.hasOwnProperty.call(verified, key)) value = verified[key];
      else value = row[18 + index];
      row[23 + index] = value;
    });
    row[28] = options.destId === undefined ? 'dest1' : options.destId;
    row[29] = options.destSheet === undefined ? '入力用シート' : options.destSheet;
    row[30] = options.destRow === undefined ? '' : options.destRow;
    row[39] = '2';
    row[40] = '3';
    row[41] = options.active === undefined ? true : options.active;
    row[42] = options.invalidationReason || '';
    row[43] = options.registeredAt === undefined ? '2026-01-01T00:00:00+09:00' : options.registeredAt;
    row[44] = options.updatedAt || '';
    if (planned.g !== undefined) row[45] = planned.g;
    if (verified && Object.prototype.hasOwnProperty.call(verified, 'g')) row[46] = verified.g;
    else if (planned.g !== undefined) row[46] = planned.g;
    if (planned.c !== undefined) row[47] = planned.c;
    if (verified && Object.prototype.hasOwnProperty.call(verified, 'c')) row[48] = verified.c;
    else if (planned.c !== undefined) row[48] = planned.c;
    return row;
  }

  function addTx(options) {
    const sheet = masterSheet('クレカ取引ログ');
    const rowNumber = sheet.getLastRow() + 1;
    sheet.getRange(rowNumber, 1, 1, 49).setValues([txRowData(options)]);
    return rowNumber;
  }

  function indexSheetName(customerId, year) {
    return 'TXIDX_' + customerId + '_' + year;
  }

  function ensureIndexSheet(customerId, year, maxRows) {
    const spreadsheet = txidxSpreadsheet();
    let sheet = spreadsheet.getSheetByName(indexSheetName(customerId, year));
    if (!sheet) {
      sheet = spreadsheet.insertSheet(indexSheetName(customerId, year), {
        values: [['取引ID完全値', '顧客ID', 'ファイルID', '出現順', '取引同一性ハッシュ',
          '明細内容ハッシュ', 'hashVersion', 'freee取込状態', '有効', '登録日時', '最終更新日時']],
        maxRows: maxRows || 100, maxColumns: 11
      });
    }
    return sheet;
  }

  function addIndexRow(fullTxId, customerId, fileId, year, options = {}) {
    const sheet = options.noCreate ? txidxSpreadsheet().getSheetByName(indexSheetName(customerId, year))
      : ensureIndexSheet(customerId, year, 100);
    if (!sheet) return null;
    const rowNumber = sheet.getLastRow() + 1;
    sheet.getRange(rowNumber, 1, 1, 11).setValues([[
      fullTxId, options.indexCustomerId === undefined ? customerId : options.indexCustomerId,
      options.indexFileId === undefined ? fileId : options.indexFileId,
      0, 'identity', 'content', '3',
      options.freeeStatus === undefined ? 'NOT_IMPORTED' : options.freeeStatus,
      options.active === undefined ? true : options.active,
      options.registeredAt === undefined ? '2026-01-01T00:00:00+09:00' : options.registeredAt,
      options.updatedAt === undefined ? '2026-01-01T00:00:00+09:00' : options.updatedAt
    ]]);
    return rowNumber;
  }

  function addReview(options) {
    const sheet = masterSheet('要確認');
    const rowNumber = sheet.getLastRow() + 1;
    const row = blank(32);
    row[0] = options.reviewId;
    row[1] = options.status || 'OPEN';
    row[2] = options.reviewType || 'PARTNER';
    row[3] = options.suppressionKey || (String(row[2]) + ':' + String(options.fullTxId || options.fileId || 'file1'));
    row[4] = options.fullTxId || '';
    row[5] = '';
    row[6] = options.customerId === undefined ? 'C001' : options.customerId;
    row[7] = '架空顧客一';
    row[8] = options.fileId === undefined ? 'file1' : options.fileId;
    row[9] = options.fileName || FILE_NAME;
    row[10] = '入力用シート';
    row[11] = options.sourceRow === undefined ? 2 : options.sourceRow;
    row[12] = 'dest1';
    row[13] = '入力用シート';
    row[14] = options.merchant || '架空ストアA';
    row[15] = options.merchantNormalized || '架空ストアA';
    row[18] = options.originalDate || '2025-12-10';
    row[19] = options.originalAmount === undefined ? 1000 : options.originalAmount;
    row[20] = options.originalPurpose || '仕入れ';
    row[24] = options.destinationRow === undefined ? '' : options.destinationRow;
    row[25] = options.detail === undefined ? '' : options.detail;
    row[26] = options.registeredAt || '2026-01-01T00:00:00+09:00';
    row[27] = options.reviewerEmail || '';
    row[28] = options.reviewedAt || '';
    row[29] = options.resolveOperation || '';
    row[30] = options.resolverRole || '';
    row[31] = options.excludeReason || '';
    sheet.getRange(rowNumber, 1, 1, 32).setValues([row]);
    return {reviewId: options.reviewId, rowNumber: rowNumber};
  }

  function appendLeaseRow(options) {
    const sheet = masterSheet('処理リース');
    const rowNumber = sheet.getLastRow() + 1;
    const heartbeat = options && options.lastHeartbeat ? options.lastHeartbeat : new Date().toISOString();
    sheet.getRange(rowNumber, 1, 1, 10).setValues([[
      options.leaseId, options.customerId || 'C001', options.fileId || 'file1',
      options.runId, options.owner || 'owner@example.com', '',
      heartbeat, heartbeat, 'ACTIVE', options.purpose || 'WRITE_ONLY'
    ]]);
    return rowNumber;
  }

  function deleteLeaseRows(fileId) {
    const sheet = masterSheet('処理リース');
    const rows = sheetValues(sheet);
    for (let r = rows.length; r >= 2; r -= 1) {
      if (String(rows[r - 1][2]) === String(fileId)) sheet.deleteRow(r);
    }
  }

  function makeContext(world, overrides = {}) {
    return Object.assign({
      customer: call('getCustomerById', [world.customerId]),
      actor: 'owner@example.com',
      role: 'SYSTEM_ADMIN',
      startedAt: evaluate('partnerBatchClockNow_()')
    }, overrides);
  }

  function preview(world, context) {
    return call('reimportPreview_', [world.customerId, world.fileId, context || makeContext(world)]);
  }

  function runReimport(world, token, options = {}) {
    const context = options.context || makeContext(world);
    return call('reimportRun_', [world.customerId, world.fileId, context,
      {token: token, notImportedToFreee: options.notImportedToFreee === true}]);
  }

  function auditRows() {
    const rows = sheetValues(masterSheet('監査ログ'));
    return rows.slice(1).filter((row) => row.some((value) => value !== ''));
  }

  function auditRowsWithoutLeaseRelease() {
    return auditRows().filter((row) => String(row[2]) !== 'LEASE_RELEASE');
  }

  function captureTables(options = {}) {
    const result = {};
    master().getSheets().forEach((sheet) => {
      if (sheet.getName() === '処理リース') return;
      if (sheet.getName() === '監査ログ') return;
      result['master:' + sheet.getName()] = sheetValues(sheet);
    });
    result['master:audit'] = auditRowsWithoutLeaseRelease();
    const indexSpreadsheet = txidxSpreadsheet();
    indexSpreadsheet.getSheets().forEach((sheet) => {
      result['txidx:' + sheet.getName()] = sheetValues(sheet);
    });
    (options.destIds || ['dest1']).forEach((id) => {
      destSpreadsheet(id).getSheets().forEach((sheet) => {
        result['dest:' + id + ':' + sheet.getName()] = sheetValues(sheet);
      });
    });
    return result;
  }

  function captureNoWrite(world, fn, options = {}) {
    const before = captureTables({destIds: options.destIds || [world.destId]});
    const activeBefore = call('activeLeases_', []);
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.resetApiCallCounts();
    const result = fn();
    assert.deepEqual(captureTables({destIds: options.destIds || [world.destId]}), before);
    assert.equal(gas.stubs.getPropertyWrites().length, 0, 'property writes must be 0');
    assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0, 'batchUpdate must be 0');
    if (options.allowLeaseCleanup === true) {
      // リースは取って外した後の形（無ければ同じ）だけを許す。
      const activeAfter = call('activeLeases_', []);
      assert.deepEqual(activeAfter.filter((lease) => String(lease.fileId) === String(world.fileId)), []);
    } else {
      assert.deepEqual(call('activeLeases_', []), activeBefore);
    }
    return result;
  }

  function reachableRowValues(sheet, rowNumber, columns) {
    return columns.map((column) => cell(sheet, rowNumber, column));
  }

  /** 2 取引（TXA=確定・TXB=要確認 1 件）の標準の世界。 */
  function twoTxWorld(options = {}) {
    const world = setupDirect(Object.assign({
      txRows: 20, destRows: 20, reviewRows: 10, auditRows: 30
    }, options));
    seedProcess(world, Object.assign({
      state: 'REVIEW_WAIT',
      originalFileName: PREFIXED_NAME,
      submittedContentHash: 'submitted-hash-old'
    }, options.process || {}));
    setDestRow(2, {b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアA', m: 1000, txId: TXA, g: '課税10%', l: '', c: 'A001'});
    setDestRow(3, {b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアB', m: 2000, txId: TXB, g: '課税10%', l: '', c: 'A002'});
    const rowA = addTx({
      id: TXA, status: 'COMMITTED', date: '2025-12-10', merchant: '架空ストアA',
      amount: 1000, purpose: '仕入れ', destRow: 2, sourceRow: 2,
      planned: {b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000, g: '課税10%', c: 'A001'},
      verified: {b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000, g: '課税10%', c: 'A001'},
      registeredAt: '2026-01-01T00:00:00+09:00'
    });
    const rowB = addTx({
      id: TXB, status: 'REVIEW_REQUIRED', date: '2025-12-11', merchant: '架空ストアB',
      amount: 2000, purpose: '仕入れ', destRow: 3, sourceRow: 3,
      planned: {b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアB',
        m: 2000, g: '課税10%', c: 'A002'},
      verified: {b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアB',
        m: 2000, g: '課税10%', c: 'A002'},
      registeredAt: '2026-01-01T00:00:00+09:00'
    });
    addIndexRow(TXA, world.customerId, world.fileId, 2026, {freeeStatus: 'NOT_IMPORTED'});
    addIndexRow(TXB, world.customerId, world.fileId, 2026, {freeeStatus: 'NOT_IMPORTED'});
    const review = addReview({
      reviewId: 'RV_RI_1', status: 'OPEN', reviewType: 'PARTNER',
      fullTxId: TXB, fileId: world.fileId, customerId: world.customerId,
      sourceRow: 3, destinationRow: 3, detail: '{"kind":"PARTNER"}',
      merchant: '架空ストアB'
    });
    world.txA = TXA;
    world.txB = TXB;
    world.rowA = rowA;
    world.rowB = rowB;
    world.review = review;
    world.processRunId = 'RUN_1';
    return world;
  }

  /** 1 取引の小さな世界。`options.tx` で取引の属性を変える。 */
  function oneTxWorld(options = {}) {
    const world = setupDirect(Object.assign({
      txRows: 10, destRows: 12, reviewRows: 10, auditRows: 20
    }, options));
    seedProcess(world, Object.assign({
      state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
      submittedContentHash: 'submitted-hash-old'
    }, options.process || {}));
    const txOptions = Object.assign({
      id: TXA, status: 'COMMITTED', date: '2025-12-10', merchant: '架空ストアA',
      amount: 1000, purpose: '仕入れ', destRow: 2, sourceRow: 2,
      planned: {b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000, g: '課税10%', c: 'A001'},
      verified: {b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000, g: '課税10%', c: 'A001'},
      registeredAt: '2026-01-01T00:00:00+09:00'
    }, options.tx || {});
    if (options.tx && options.tx.planned) {
      txOptions.planned = Object.assign({
        b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000, g: '課税10%', c: 'A001'
      }, options.tx.planned);
    }
    if (options.tx && options.tx.verified) {
      txOptions.verified = Object.assign({
        b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000, g: '課税10%', c: 'A001'
      }, options.tx.verified);
    }
    const txRow = addTx(txOptions);
    if (options.destRow !== false) {
      setDestRow(2, Object.assign({
        b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000, txId: TXA, g: '課税10%', l: '', c: 'A001'
      }, options.destRow || {}), world.destId);
    }
    if (options.index !== false) {
      const indexOptions = Object.assign({freeeStatus: txOptions.freeeStatus === undefined ?
        'NOT_IMPORTED' : txOptions.freeeStatus}, options.index || {});
      addIndexRow(txOptions.id, world.customerId, world.fileId, 2026, indexOptions);
    }
    world.tx = txOptions;
    world.txRow = txRow;
    world.txA = txOptions.id;
    return world;
  }

  /** T2 の終わりの状態（2 取引の標準の世界）。 */
  function assertTwoTxReimported(world, result, options = {}) {
    assert.equal(result.ok, true, JSON.stringify(result));
    if (options.code !== undefined) assert.equal(result.code, options.code);
    assert.equal(result.fileId, world.fileId);
    assert.equal(result.fileName, FILE_NAME);
    assert.equal(result.previousState, options.previousState || 'REVIEW_WAIT');
    assert.equal(result.nextState, 'DISCOVERED');
    assert.equal(result.canceled, 2);
    if (options.expectRowsCleared !== undefined) assert.equal(result.rowsCleared, options.expectRowsCleared);
    if (options.expectReviewsClosed !== undefined) assert.equal(result.reviewsClosed, options.expectReviewsClosed);
    assert.equal(result.renameState, 'OK');
    assert.equal(result.resumed, Boolean(options.resumed));
    assert.equal(typeof result.ms, 'number');
    assert.equal(typeof result.reads, 'number');

    const dest = destSheet(world.destId, world.destSheetName);
    const columns = [2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.deepEqual(reachableRowValues(dest, 2, columns), blank(9).map(() => ''));
    assert.deepEqual(reachableRowValues(dest, 3, columns), blank(9).map(() => ''));

    const txlog = masterSheet('クレカ取引ログ');
    [world.rowA, world.rowB].forEach((rowNumber) => {
      assert.equal(cell(txlog, rowNumber, 10), 'CANCELED');
      assert.equal(cell(txlog, rowNumber, 42), false);
      assert.equal(cell(txlog, rowNumber, 43), 'CANCEL_REPROCESS');
      assert.notEqual(String(cell(txlog, rowNumber, 45)), '');
    });
    if (world.originalL) {
      assert.equal(cell(txlog, world.rowA, 12), world.originalL.rowA);
      assert.equal(cell(txlog, world.rowB, 12), world.originalL.rowB);
    }

    const index2026 = gas.stubs.getSpreadsheet('txidx').getSheetByName('TXIDX_C001_2026');
    const indexRows = sheetValues(index2026);
    for (let r = 1; r < indexRows.length; r += 1) {
      if (String(indexRows[r][0]) === TXA || String(indexRows[r][0]) === TXB) {
        assert.equal(indexRows[r][8], false);
        assert.notEqual(String(indexRows[r][10]), '');
      }
    }

    const reviewRow = world.review ? sheetValues(masterSheet('要確認'))[world.review.rowNumber - 1] : null;
    if (reviewRow) {
      assert.equal(reviewRow[1], 'EXCLUDED');
      assert.equal(reviewRow[27], 'owner@example.com');
      assert.notEqual(String(reviewRow[28]), '');
      assert.equal(reviewRow[29], 'CANCEL_FILE');
      assert.equal(reviewRow[30], 'SYSTEM_ADMIN');
      assert.equal(reviewRow[31], 'CANCELED');
      if (options.reviewDetail !== undefined) assert.equal(reviewRow[25], options.reviewDetail);
    }

    const process = sheetValues(masterSheet('クレカ処理ログ'))[1];
    assert.equal(process[16], 'DISCOVERED');
    assert.equal(process[12], '');
    const permanent = sheetValues(masterSheet('恒久ファイルインデックス'))[1];
    assert.equal(permanent[3], 'DISCOVERED');
    assert.equal(permanent[5], '');

    if (options.driveName !== false) {
      assert.equal(gas.stubs.getFile(world.fileId).getName(), FILE_NAME);
    }
    assert.deepEqual(call('activeLeases_', []).filter((lease) =>
      String(lease.fileId) === String(world.fileId)), []);
    assert.equal(readMarkerRaw(world.fileId), null);
    assert.equal(call('reimportPendingFileIds_', [])[world.fileId], undefined);
  }

  function assertAuditShape(opId, expectedTxIds, options = {}) {
    const audits = auditRows();
    const cancelRows = audits.filter((row) => String(row[2]) === 'CANCEL');
    const fileRows = audits.filter((row) => String(row[2]) === 'REVIEW_RESOLVE' &&
      String(row[6]) === 'FILE');
    assert.equal(cancelRows.length, expectedTxIds.length);
    cancelRows.forEach((row) => {
      assert.ok(String(row[0]).startsWith(opId + '-T'));
      assert.equal(row[7], expectedTxIds[Number(String(row[0]).slice((opId + '-T').length))]);
      assert.equal(row[8], 'C001');
      assert.equal(row[11], 'CANCEL_REPROCESS');
    });
    const cancelIds = cancelRows.map((row) => row[0]);
    assert.equal(new Set(cancelIds).size, cancelIds.length);
    const ourFile = fileRows.filter((row) => row[0] === opId + '-F');
    assert.equal(ourFile.length, 1);
    assert.equal(ourFile[0][8], 'C001');
    assert.equal(ourFile[0][11], 'WEBAPP');
    assert.equal(Number(JSON.parse(ourFile[0][10]).canceled), expectedTxIds.length);
    const allIds = audits.map((row) => String(row[0]));
    assert.equal(new Set(allIds).size, allIds.length, 'audit IDs must not repeat');
    assert.equal(call('verifyChain', ['FULL']).ok, true);
  }

  function extractOpIdFromAudits() {
    const fileRows = auditRows().filter((row) => String(row[2]) === 'REVIEW_RESOLVE' &&
      String(row[6]) === 'FILE' && String(row[0]).endsWith('-F'));
    assert.ok(fileRows.length >= 1);
    return String(fileRows[fileRows.length - 1][0]).slice(0, -2);
  }

  // ================= T1 =================
  test('reimport T1: preview counts, token determinism and zero writes (REVIEW_WAIT)', () => {
    const world = richWorldTwo();
    const beforeProps = JSON.stringify(scriptProps());
    const result = captureNoWrite(world, () => preview(world), {allowLeaseCleanup: true});
    assert.equal(result.ok, true);
    assert.equal(result.resume, false);
    assert.equal(result.state, 'REVIEW_WAIT');
    assert.equal(result.stateLabel, call('menuFileStateLabel_', ['REVIEW_WAIT']));
    assert.equal(result.fileName, FILE_NAME);
    assert.equal(result.requiresFreeeConfirmation, false);
    assert.deepEqual(result.blockers, []);
    assert.deepEqual(result.counts, {
      transactions: 12,
      rowsToClear: 10,
      alreadyEmpty: 1,
      noRow: 1,
      terminalRows: 0,
      openReviews: 2,
      personDecisions: 2,
      reviewerExcluded: 1,
      manualEdits: 2,
      uncheckedRows: 1,
      canceledOrDeleted: 2
    });
    assert.equal(typeof result.token, 'string');
    assert.equal(result.token.length, 64);
    assert.equal(JSON.stringify(scriptProps()), beforeProps);
    const again = preview(world);
    assert.equal(again.token, result.token, 'same material gives same token');
    const fileChanged = richWorldTwo({fileId: 'file2', customerId: 'C001'});
    const filePreview = preview(fileChanged);
    assert.ok(filePreview.ok);
    assert.notEqual(filePreview.token, result.token, 'fileId changes token');
    const customerChanged = richWorldTwo({customerId: 'C002', fileId: 'file1'});
    const customerPreview = preview(customerChanged);
    assert.ok(customerPreview.ok);
    assert.notEqual(customerPreview.token, result.token, 'customerId changes token');
  });

  function richWorldTwo(options = {}) {
    const fileId = options.fileId || 'file1';
    const customerId = options.customerId || 'C001';
    const world = setupDirect(Object.assign({
      txRows: 40, destRows: 40, reviewRows: 30, auditRows: 40,
      fileId: fileId, customerId: customerId
    }, options));
    seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
      submittedContentHash: 'hash-rich'});

    let counter = 0;
    let reviewCounter = 0;
    function addRich(spec) {
      counter += 1;
      const id = 'TX_RICH_' + String(counter).padStart(2, '0');
      const basePlanned = {
        b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: 1000 + counter, g: '課税10%', c: 'C' + counter
      };
      const planned = Object.assign({}, basePlanned, spec.planned || {});
      const verified = spec.verified === null ? {
        b: '', f: '', i: '', k: '', m: '', g: '', c: ''
      } : Object.assign({}, planned, spec.verified || {});
      const destRowNumber = spec.destRow === undefined ? counter + 1 : spec.destRow;
      const hasDest = spec.hasDest !== false;
      const rowNumber = addTx({
        id: id, status: spec.status, customerId: customerId, fileId: fileId,
        merchant: '架空ストアA', amount: planned.m,
        destRow: destRowNumber, destId: hasDest ? 'dest1' : '',
        destSheet: hasDest ? '入力用シート' : '',
        sourceRow: counter + 1, planned: planned, verified: verified,
        freeeStatus: 'NOT_IMPORTED', registeredAt: '2026-01-01T00:00:00+09:00'
      });
      if (spec.writeDest !== false) {
        const destFields = {
          b: planned.b, f: planned.f, i: planned.i, k: planned.k, m: planned.m,
          txId: id, g: planned.g, l: '', c: planned.c
        };
        Object.assign(destFields, spec.dest || {});
        setDestRow(destRowNumber, destFields);
      }
      addIndexRow(id, customerId, fileId, 2026, {freeeStatus: 'NOT_IMPORTED'});
      if (spec.review) {
        reviewCounter += 1;
        addReview(Object.assign({
          reviewId: 'RV_RICH_' + reviewCounter, fileId: fileId, customerId: customerId,
          fullTxId: id, sourceRow: rowNumber
        }, spec.review));
      }
      return id;
    }

    // 確定 3
    addRich({status: 'COMMITTED'});
    addRich({status: 'COMMITTED'});
    addRich({status: 'COMMITTED'});
    // 要確認 2（開いている）
    addRich({status: 'REVIEW_REQUIRED', review: {status: 'OPEN', reviewType: 'PARTNER'}});
    addRich({status: 'REVIEW_REQUIRED', review: {status: 'IN_PROGRESS', reviewType: 'DATE'}});
    // 人が確定した要確認 1
    addRich({status: 'COMMITTED', review: {status: 'RESOLVED', reviewType: 'PARTNER',
      reviewedAt: '2026-01-02T00:00:00+09:00', reviewerEmail: 'reviewer@example.com'}});
    // 手で直した行 1（B）
    addRich({status: 'COMMITTED', dest: {b: '2025-12-20'}});
    // C だけ手で直した行 1
    addRich({status: 'COMMITTED', planned: {c: '294'}, verified: {c: '294'}, dest: {c: '999'}});
    // C が数 294 と文字 '294' で違うだけの行（手直しに数えない）
    addRich({status: 'COMMITTED', planned: {c: '294'}, verified: {c: '294'}, dest: {c: 294}});
    // 検証値の無い行 1
    addRich({status: 'COMMITTED', verified: null});
    // 人が対象外にした取引 1（CANCELED・行は空・EXCLUDED/REVIEWER_JUDGEMENT）
    addRich({status: 'CANCELED', writeDest: false, destRow: 20,
      review: {status: 'EXCLUDED', reviewType: 'PRIOR_YEAR', excludeReason: 'REVIEWER_JUDGEMENT'}});
    // 前年分で外した取引 1（CANCELED・転記先なし）
    addRich({status: 'CANCELED', hasDest: false, writeDest: false, destRow: '',
      planned: {}, verified: null});

    world.customerId = customerId;
    world.fileId = fileId;
    return world;
  }

  // ================= T2 =================
  test('reimport T2: full run on REVIEW_WAIT clears rows, invalidates log/index, closes reviews, audits and rewinds', () => {
    const world = twoTxWorld();
    world.originalL = {
      rowA: cell(masterSheet('クレカ取引ログ'), world.rowA, 12),
      rowB: cell(masterSheet('クレカ取引ログ'), world.rowB, 12)
    };
    const p = preview(world);
    assert.equal(p.ok, true);
    assert.equal(p.blockers.length, 0);
    const result = runReimport(world, p.token, {notImportedToFreee: false});
    assert.equal(result.rowsCleared, 2);
    assert.equal(result.reviewsClosed, 1);
    assertTwoTxReimported(world, result, {
      expectRowsCleared: 2, expectReviewsClosed: 1,
      reviewDetail: '{"kind":"PARTNER"}'
    });
    const opId = extractOpIdFromAudits();
    assertAuditShape(opId, [TXA, TXB]);
    const fileAudit = auditRows().find((row) => row[0] === opId + '-F');
    const after = JSON.parse(fileAudit[10]);
    assert.equal(after.fileState, 'DISCOVERED');
    assert.equal(after.operation, 'REIMPORT_FILE');
    assert.equal(after.operationId, opId);
    assert.equal(after.canceled, 2);
    assert.equal(after.rowsCleared, 2);
    assert.equal(after.reviewsClosed, 1);
    assert.equal(JSON.parse(fileAudit[9]).fileState, 'REVIEW_WAIT');
    const leaseRelease = auditRows().filter((row) => String(row[2]) === 'LEASE_RELEASE');
    assert.ok(leaseRelease.some((row) => row[11] === 'REIMPORT_DONE'));
  });

  // ================= T3 =================
  test('reimport T3: COMPLETED requires the freee confirmation and runs with it', () => {
    const world = twoTxWorld({process: {state: 'COMPLETED'}});
    const p = preview(world);
    assert.equal(p.ok, true);
    assert.equal(p.state, 'COMPLETED');
    assert.equal(p.requiresFreeeConfirmation, true);
    assert.equal(p.blockers.length, 0);

    const noConfirm = captureNoWrite(world, () =>
      runReimport(world, p.token, {notImportedToFreee: false}), {allowLeaseCleanup: true});
    assert.equal(noConfirm.ok, false);
    assert.equal(noConfirm.code, 'FREEE_CONFIRMATION_REQUIRED');

    const confirmed = runReimport(world, p.token, {notImportedToFreee: true});
    assertTwoTxReimported(world, confirmed, {previousState: 'COMPLETED',
      expectReviewsClosed: 1});
    assert.equal(confirmed.rowsCleared, 2);
  });

  function expectPreviewBlocker(world, code, options = {}) {
    const p = captureNoWrite(world, () => preview(world), {allowLeaseCleanup: true});
    assert.equal(p.ok, true);
    const blocker = p.blockers.find((item) => item.code === code);
    assert.ok(blocker, 'blocker ' + code + ' expected, got ' + JSON.stringify(p.blockers));
    if (options.blockerCount !== undefined) assert.equal(blocker.count, options.blockerCount);
    const r = captureNoWrite(world, () => runReimport(world, p.token,
      {notImportedToFreee: options.notImportedToFreee === true}), {allowLeaseCleanup: true});
    assert.equal(r.ok, false);
    assert.equal(r.code, code);
    assert.ok(r.blockers && r.blockers.some((item) => item.code === code));
    return {preview: p, run: r};
  }

  // ================= T5 =================
  test('reimport T5: freee statuses stop with FREEE_IMPORTED or DATA_MISMATCH and write nothing', () => {
    for (const [status, code] of [['IMPORTED', 'FREEE_IMPORTED'],
      ['NEEDS_FREEE_FIX', 'FREEE_IMPORTED'], ['', 'DATA_MISMATCH'], ['SOMETHING_ELSE', 'DATA_MISMATCH']]) {
      const world = oneTxWorld({tx: {freeeStatus: status}});
      expectPreviewBlocker(world, code, {blockerCount: 1});
    }
  });

  // ================= T6 =================
  test('reimport T6: the destination-row classification table stops conflicts/mismatches and ignores terminal rows', () => {
    // ID が 2 か所 → DESTINATION_ROW_CONFLICT
    let world = oneTxWorld();
    setDestRow(3, {txId: TXA, b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアA', m: 1000, g: '課税10%', l: '', c: 'A001'});
    expectPreviewBlocker(world, 'DESTINATION_ROW_CONFLICT');

    // ID が AE と別の行 → DESTINATION_ROW_MISMATCH
    world = oneTxWorld({tx: {destRow: 3}});
    expectPreviewBlocker(world, 'DESTINATION_ROW_MISMATCH');

    // 生きた取引の AE の行にほかの ID → DESTINATION_ROW_MISMATCH
    world = oneTxWorld({destRow: {txId: 'TX_OTHER_ROW'}});
    expectPreviewBlocker(world, 'DESTINATION_ROW_MISMATCH');

    // 生きた取引の AE の行に ID は無いが値がある → DESTINATION_ROW_MISMATCH
    world = oneTxWorld({destRow: {txId: '', b: '2025-12-10', f: DICT_PARTNER,
      i: '仕入れ', k: '架空ストアA', m: 1000}});
    expectPreviewBlocker(world, 'DESTINATION_ROW_MISMATCH');

    // 終端の取引で同じ形 → NO_ROW でその行に触らない
    world = oneTxWorld({tx: {status: 'CANCELED', destRow: 2},
      destRow: {txId: 'TX_OTHER_ROW', b: '2025-12-10', f: DICT_PARTNER,
        i: '仕入れ', k: '架空ストアA', m: 1000, g: '課税10%', l: '', c: 'A001'}});
    const beforeOther = sheetValues(destSheet('dest1'));
    let p = preview(world);
    assert.equal(p.ok, true);
    assert.deepEqual(p.blockers, []);
    assert.equal(p.counts.noRow, 1);
    assert.equal(p.counts.rowsToClear, 0);
    const terminalRun = runReimport(world, p.token);
    assert.equal(terminalRun.ok, true);
    assert.deepEqual(sheetValues(destSheet('dest1')), beforeOther,
      'terminal NO_ROW row must not be touched');
    assert.equal(cell(masterSheet('クレカ取引ログ'), world.txRow, 42), false);

    // AE が空でも ID が 1 か所にある（予約だけされた取引）→ CLEAR
    world = oneTxWorld({tx: {destRow: ''}});
    p = preview(world);
    assert.equal(p.ok, true);
    assert.equal(p.counts.rowsToClear, 1);
    const cleared = runReimport(world, p.token);
    assert.equal(cleared.ok, true);
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 2, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));

    // 生きた取引 2 つが同じ AE を指す → DESTINATION_ROW_CONFLICT
    world = oneTxWorld();
    addTx({id: TXB, status: 'COMMITTED', destRow: 5, sourceRow: 3,
      planned: {b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアB',
        m: 2000, g: '課税10%', c: 'A002'},
      verified: {b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアB',
        m: 2000, g: '課税10%', c: 'A002'}});
    setDestRow(5, {txId: TXB, b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアB', m: 2000, g: '課税10%', c: 'A002'});
    addIndexRow(TXB, 'C001', 'file1', 2026);
    // AE を揃える: 両方とも 5 を指す（TXA は destRow 5、TXB も 5）
    world = oneTxWorld({tx: {destRow: 5}});
    addTx({id: TXB, status: 'COMMITTED', destRow: 5, sourceRow: 3,
      planned: {b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアB',
        m: 2000, g: '課税10%', c: 'A002'},
      verified: {b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアB',
        m: 2000, g: '課税10%', c: 'A002'}});
    setDestRow(5, {txId: TXB, b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアB', m: 2000, g: '課税10%', c: 'A002'});
    addIndexRow(TXB, 'C001', 'file1', 2026);
    expectPreviewBlocker(world, 'DESTINATION_ROW_CONFLICT');
  });

  // ================= T6b =================
  test('reimport T6b: terminal NO_ROW rows with hand-written values stay untouched; marker tx rows only for CLEAR; rows outside the index are done', () => {
    // 終端の取引（CANCELED・人が対象外にした形）の AE の行に ID は無いが値がある。
    // 同じ世界に CLEAR の取引も置き、印の tx の 2 つ目が CLEAR だけ行番号になることを見る。
    let world = oneTxWorld({tx: {status: 'CANCELED', destRow: 2},
      destRow: {txId: '', b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
        k: '架空ストアA', m: 1000, g: '課税10%', l: '人が書いたメモ', c: 'A001'}});
    const rowBNumber = addTx({id: TXB, status: 'COMMITTED', destRow: 3, sourceRow: 3});
    setDestRow(3, {txId: TXB, b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアA', m: 1000, g: '課税10%', l: '', c: 'A001'});
    addIndexRow(TXB, 'C001', 'file1', 2026, {freeeStatus: 'NOT_IMPORTED'});
    const row2Before = sheetValues(destSheet('dest1'))[1];
    let p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    assert.deepEqual(p.blockers, []);
    assert.equal(p.counts.noRow, 1);
    assert.equal(p.counts.rowsToClear, 1);
    let stopped = withFault({REIMPORT_AFTER_TXLOG: true}, () => runReimport(world, p.token));
    assert.equal(stopped.ok, false);
    assert.equal(stopped.code, 'INTERRUPTED');
    const firstMarker = parseMarker('file1');
    assert.equal(firstMarker.tx.length, 2);
    const markerByRow = Object.create(null);
    firstMarker.tx.forEach(function(entry) { markerByRow[entry[0]] = entry; });
    assert.equal(markerByRow[world.txRow][1], 0,
      'terminal NO_ROW transaction must store 0, not its AE row');
    assert.equal(markerByRow[rowBNumber][1], 3, 'CLEAR transaction stores its destination row');
    const resumed = runReimport(world, firstMarker.opId);
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    assert.equal(resumed.resumed, true);
    assert.deepEqual(sheetValues(destSheet('dest1'))[1], row2Before,
      'hand-written terminal row must not change by one cell');
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 3, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.equal(cell(masterSheet('クレカ取引ログ'), world.txRow, 42), false);
    assert.equal(call('getFileState', ['file1']), 'DISCOVERED');

    // CLEAR の行が続きの時に索引の外（表が縮んだ）→ 済みとして進む。
    world = oneTxWorld();
    p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    assert.equal(p.counts.rowsToClear, 1);
    stopped = withFault({REIMPORT_AFTER_AUDIT: true}, () => runReimport(world, p.token));
    assert.equal(stopped.code, 'INTERRUPTED');
    const shrunkMarker = parseMarker('file1');
    assert.equal(shrunkMarker.tx[0][1], 2, 'CLEAR row is in the marker before shrinking');
    const dest = destSheet('dest1');
    dest.deleteRows(2, dest.getMaxRows() - 1);
    assert.equal(dest.getMaxRows(), 1);
    let destWrites = 0;
    let afterShrink;
    try {
      gas.stubs.onValuesBatchUpdate((request, spreadsheetId) => {
        if (String(spreadsheetId) === world.destId) destWrites += 1;
      });
      afterShrink = runReimport(world, shrunkMarker.opId);
    } finally {
      gas.stubs.onValuesBatchUpdate(null);
    }
    assert.equal(afterShrink.ok, true, JSON.stringify(afterShrink));
    assert.equal(afterShrink.resumed, true);
    assert.equal(afterShrink.rowsCleared, 0);
    assert.equal(destWrites, 0,
      'a row outside the index must be treated as done, without clearing');
    assert.equal(readMarkerRaw('file1'), null);
    assert.equal(call('getFileState', ['file1']), 'DISCOVERED');
  });

  // ================= T7 =================
  test('reimport T7: destination rules stop unrecorded/mismatched and read no destination for terminal-only files', () => {
    // AC あり AD 空
    let world = oneTxWorld({tx: {destSheet: ''}});
    expectPreviewBlocker(world, 'UNRECORDED_DESTINATION');

    // AC 空の生きた取引
    world = oneTxWorld({tx: {destId: '', destSheet: '', destRow: ''}});
    expectPreviewBlocker(world, 'UNRECORDED_DESTINATION');

    // AC 空・AE 空の終端（前年分）だけ → 止めずに NO_ROW・転記先を読まない
    world = oneTxWorld({tx: {status: 'CANCELED', destId: '', destSheet: '', destRow: ''},
      destRow: false});
    let buildCalls = 0;
    const realBuild = gas.context.buildIndex;
    let p = withMocks({buildIndex(...args) {
      buildCalls += 1;
      return realBuild.apply(this, args);
    }}, () => captureNoWrite(world, () => preview(world), {allowLeaseCleanup: false}));
    assert.equal(p.ok, true);
    assert.deepEqual(p.blockers, []);
    assert.equal(p.counts.noRow, 1);
    assert.equal(buildCalls, 0, 'must not read the destination');

    // (AC, AD) が 2 種類 → DESTINATION_MISMATCH・buildIndex を呼ばない
    world = oneTxWorld();
    addTx({id: TXB, status: 'COMMITTED', destRow: 5, destId: 'dest2',
      destSheet: '入力用シート', sourceRow: 3});
    addIndexRow(TXB, 'C001', 'file1', 2026);
    buildCalls = 0;
    const resultCapture = captureNoWrite(world, () => {
      const previewResult = withMocks({buildIndex(...args) {
        buildCalls += 1;
        return realBuild.apply(this, args);
      }}, () => preview(world));
      assert.equal(previewResult.ok, true);
      assert.ok(previewResult.blockers.some((item) => item.code === 'DESTINATION_MISMATCH'));
      assert.equal(buildCalls, 0, 'blocked before reading destination index');
      const runResult = runReimport(world, previewResult.token);
      assert.equal(runResult.ok, false);
      assert.equal(runResult.code, 'DESTINATION_MISMATCH');
      return runResult;
    }, {allowLeaseCleanup: true});
    assert.equal(resultCapture.code, 'DESTINATION_MISMATCH');
  });

  // ================= T8 =================
  test('reimport T8: customer mismatches throw AuthorizationError or stop with DATA_MISMATCH', () => {
    // 処理ログの顧客違い → AuthorizationError（確認）
    let world = oneTxWorld();
    masterSheet('クレカ処理ログ').getRange(2, 6).setValue('C999');
    let before = captureTables({destIds: [world.destId]});
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.resetApiCallCounts();
    let error = caught(() => preview(world));
    assert.equal(error.name, 'AuthorizationError');
    assert.match(String(error.message), /選択されたファイルはこのフォルダにありません/);
    assert.deepEqual(captureTables({destIds: [world.destId]}), before);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
    // 同じ世界で実行も AuthorizationError（リースは取って外す）
    const runBefore = captureTables({destIds: [world.destId]});
    gas.stubs.resetPropertyCallCounts();
    error = caught(() => runReimport(world, 'token-any', {notImportedToFreee: true}));
    assert.equal(error.name, 'AuthorizationError');
    assert.deepEqual(captureTables({destIds: [world.destId]}), runBefore);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(call('activeLeases_', []).filter((lease) =>
      String(lease.fileId) === 'file1').length, 0);

    // 永久索引の顧客違い → AuthorizationError
    world = oneTxWorld();
    masterSheet('恒久ファイルインデックス').getRange(2, 2).setValue('C999');
    error = caught(() => preview(world));
    assert.equal(error.name, 'AuthorizationError');

    // 取引の顧客違い → DATA_MISMATCH
    world = oneTxWorld({tx: {customerId: 'C999'}});
    expectPreviewBlocker(world, 'DATA_MISMATCH');

    // 要確認の顧客違い → DATA_MISMATCH
    world = oneTxWorld();
    addReview({reviewId: 'RV_BAD_CUSTOMER', status: 'OPEN', reviewType: 'PARTNER',
      fullTxId: TXA, fileId: 'file1', customerId: 'C999'});
    expectPreviewBlocker(world, 'DATA_MISMATCH');
  });

  function swapDestinationRows(rowA, rowB) {
    const sheet = destSheet('dest1');
    const valuesA = plain(sheet.getRange(rowA, 1, 1, 10).getValues());
    const valuesB = plain(sheet.getRange(rowB, 1, 1, 10).getValues());
    sheet.getRange(rowA, 1, 1, 10).setValues(valuesB);
    sheet.getRange(rowB, 1, 1, 10).setValues(valuesA);
  }

  function addOtherFile(world, fileId, txId, destRow) {
    const nextProcess = masterSheet('クレカ処理ログ').getLastRow() + 1;
    const processRow = blank(40);
    processRow[0] = 'RUN_OTHER';
    processRow[1] = '2026-01-01T00:00:00+09:00';
    processRow[3] = 'owner@example.com';
    processRow[5] = world.customerId;
    processRow[6] = '架空顧客一';
    processRow[7] = fileId;
    processRow[8] = FILE_NAME;
    processRow[12] = 'hash-other';
    processRow[16] = 'REVIEW_WAIT';
    processRow[30] = statePrefix('REVIEW_WAIT');
    processRow[31] = 'OK';
    processRow[32] = 0;
    masterSheet('クレカ処理ログ').getRange(nextProcess, 1, 1, 40).setValues([processRow]);
    const nextPermanent = masterSheet('恒久ファイルインデックス').getLastRow() + 1;
    const permanent = blank(13);
    permanent[0] = fileId; permanent[1] = world.customerId; permanent[2] = FILE_NAME;
    permanent[3] = 'REVIEW_WAIT'; permanent[4] = 'binary-hash';
    permanent[5] = 'hash-other'; permanent[6] = '3';
    permanent[7] = 'rev1'; permanent[8] = '2026-01-01T00:00:00+09:00';
    permanent[9] = 'RUN_OTHER'; permanent[10] = '2026-01-01T00:00:00+09:00';
    permanent[11] = '2026-01-01T00:00:00+09:00';
    masterSheet('恒久ファイルインデックス').getRange(nextPermanent, 1, 1, 13).setValues([permanent]);
    const txRowNumber = addTx({id: txId, fileId: fileId, status: 'COMMITTED', destRow: destRow,
      sourceRow: 2, planned: {b: '2025-12-12', f: DICT_PARTNER, i: '仕入れ',
        k: '架空ストアC', m: 3000, g: '課税10%', c: 'A003'},
      verified: {b: '2025-12-12', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアC',
        m: 3000, g: '課税10%', c: 'A003'}});
    setDestRow(destRow, {b: '2025-12-12', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアC', m: 3000, txId: txId, g: '課税10%', l: '', c: 'A003'});
    const indexRowNumber = addIndexRow(txId, world.customerId, fileId, 2026,
      {freeeStatus: 'NOT_IMPORTED'});
    return {txRowNumber: txRowNumber, indexRowNumber: indexRowNumber};
  }

  // ================= T9 =================
  test('reimport T9: changes after preview (review, C cell, moved row, other file token) give CHANGED_SINCE_PREVIEW', () => {
    // 要確認を1件確定
    let world = twoTxWorld();
    let p = preview(world);
    masterSheet('要確認').getRange(world.review.rowNumber, 2).setValue('RESOLVED');
    let r = captureNoWrite(world, () => runReimport(world, p.token), {allowLeaseCleanup: true});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'CHANGED_SINCE_PREVIEW');

    // C 列だけ手で直した
    world = twoTxWorld();
    p = preview(world);
    destSheet('dest1').getRange(2, 10).setValue('A999');
    r = captureNoWrite(world, () => runReimport(world, p.token), {allowLeaseCleanup: true});
    assert.equal(r.code, 'CHANGED_SINCE_PREVIEW');

    // 転記先の行が詰めで動いた
    world = twoTxWorld();
    p = preview(world);
    swapDestinationRows(2, 3);
    r = captureNoWrite(world, () => runReimport(world, p.token), {allowLeaseCleanup: true});
    assert.equal(r.code, 'CHANGED_SINCE_PREVIEW');

    // ほかのファイルの確認の token を渡す
    world = twoTxWorld();
    p = preview(world);
    addOtherFile(world, 'file2', 'TX_OTHER_FILE', 5);
    const p2 = call('reimportPreview_', ['C001', 'file2', makeContext(world)]);
    assert.equal(p2.ok, true);
    assert.notEqual(p2.token, p.token);
    r = captureNoWrite(world, () => runReimport(world, p2.token), {allowLeaseCleanup: true});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'CHANGED_SINCE_PREVIEW');
  });

  // ================= T10 =================
  test('reimport T10: re-reading the destination inside the first write lock gives CHANGED_SINCE_PREVIEW', () => {
    const world = twoTxWorld();
    const p = preview(world);
    const before = captureTables({destIds: [world.destId]});
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.resetApiCallCounts();
    const realPlan = gas.context.reimportPlan_;
    let mutated = false;
    const runResult = withMocks({
      reimportPlan_(...args) {
        const plan = realPlan.apply(this, args);
        if (!mutated) {
          mutated = true;
          destSheet('dest1').getRange(2, 7).setValue('TX_INTRUDER');
        }
        return plan;
      }
    }, () => runReimport(world, p.token));
    assert.equal(mutated, true);
    assert.equal(runResult.ok, false);
    assert.equal(runResult.code, 'CHANGED_SINCE_PREVIEW');
    const after = captureTables({destIds: [world.destId]});
    Object.keys(before).forEach((key) => {
      if (key.indexOf('dest:') === 0) return;
      assert.deepEqual(after[key], before[key], key);
    });
    const expectedDest = plain(before['dest:dest1:入力用シート']);
    expectedDest[1][6] = 'TX_INTRUDER';
    assert.deepEqual(after['dest:dest1:入力用シート'], expectedDest);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
    assert.equal(readMarkerRaw(world.fileId), null, 'no marker must be written');
    assert.equal(cell(masterSheet('クレカ取引ログ'), world.rowA, 42), true);
    assert.equal(cell(masterSheet('要確認'), world.review.rowNumber, 2), 'OPEN');
    assert.equal(call('activeLeases_', []).filter((lease) =>
      String(lease.fileId) === String(world.fileId)).length, 0);
  });

  // ================= T11 =================
  test('reimport T11: ineligible states and missing records return STATE_CHANGED without writes', () => {
    for (const state of ['DISCOVERED', 'CUSTOMER_FIX_REQUIRED', 'CANCELED', 'EXCLUDED',
      'VALIDATING', 'FAILED']) {
      const world = setupDirect();
      seedProcess(world, {state: state, originalFileName: PREFIXED_NAME});
      const p = captureNoWrite(world, () => preview(world), {allowLeaseCleanup: false});
      assert.equal(p.ok, false);
      assert.equal(p.code, 'STATE_CHANGED');
      assert.equal(p.state, state);
      assert.equal(p.stateLabel, call('menuFileStateLabel_', [state]));
      assert.equal(p.fileName, FILE_NAME);
      const r = captureNoWrite(world, () => runReimport(world, 'dummy-token'),
        {allowLeaseCleanup: true});
      assert.equal(r.ok, false);
      assert.equal(r.code, 'STATE_CHANGED');
      assert.equal(r.state, state);
      assert.equal(r.stateLabel, call('menuFileStateLabel_', [state]));
      assert.equal(r.fileName, FILE_NAME);
    }
    // 処理ログが無い → STATE_CHANGED（例外にしない）
    let world = setupDirect();
    seedProcess(world, {withProcess: false});
    let p = captureNoWrite(world, () => preview(world), {allowLeaseCleanup: false});
    assert.equal(p.ok, false);
    assert.equal(p.code, 'STATE_CHANGED');
    assert.equal(p.state, null);
    let r = captureNoWrite(world, () => runReimport(world, 'dummy-token'),
      {allowLeaseCleanup: true});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'STATE_CHANGED');
    assert.equal(r.state, null);
    // 恒久索引が無い
    world = setupDirect();
    seedProcess(world, {withPermanent: false});
    p = captureNoWrite(world, () => preview(world), {allowLeaseCleanup: false});
    assert.equal(p.ok, false);
    assert.equal(p.code, 'STATE_CHANGED');
    assert.equal(p.state, null);
  });

  function bulkWorld(count) {
    const world = setupDirect({
      txRows: count + 4, destRows: count + 4,
      reviewRows: count + 5, auditRows: count + 8
    });
    seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
      submittedContentHash: 'bulk-hash'});
    const txRows = [];
    const destRows = [];
    const reviewRows = [];
    const indexByYear = {2026: [], 2027: []};
    for (let i = 0; i < count; i += 1) {
      const id = 'TX_BULK_' + String(i + 1).padStart(4, '0');
      const year = i % 2 === 0 ? 2026 : 2027;
      const destRow = i + 2;
      const b = '2025-12-' + String(10 + (i % 15)).padStart(2, '0');
      const m = 1000 + i;
      const planned = {b: b, f: DICT_PARTNER, i: '仕入れ', k: '架空ストアA',
        m: m, g: '課税10%', c: 'A' + String(i + 1).padStart(3, '0')};
      txRows.push(txRowData({
        id: id, status: 'REVIEW_REQUIRED', date: b, merchant: '架空ストアA',
        amount: m, purpose: '仕入れ', destRow: destRow, sourceRow: i + 2,
        planned: planned, verified: planned, freeeStatus: 'NOT_IMPORTED',
        registeredAt: year + '-01-01T00:00:00+09:00'
      }));
      const dest = blank(10);
      dest[1] = planned.b; dest[2] = planned.f; dest[3] = planned.i;
      dest[4] = planned.k; dest[5] = planned.m; dest[6] = id;
      dest[7] = planned.g; dest[9] = planned.c;
      destRows.push(dest);
      const review = blank(32);
      review[0] = 'RV_BULK_' + String(i + 1).padStart(4, '0');
      review[1] = 'OPEN';
      review[2] = 'PARTNER';
      review[3] = 'PARTNER:' + id;
      review[4] = id;
      review[6] = 'C001';
      review[7] = '架空顧客一';
      review[8] = 'file1';
      review[9] = FILE_NAME;
      review[10] = '入力用シート';
      review[11] = i + 2;
      review[12] = 'dest1';
      review[13] = '入力用シート';
      review[26] = '2026-01-01T00:00:00+09:00';
      reviewRows.push(review);
      indexByYear[year].push([
        id, 'C001', 'file1', 0, 'identity', 'content', '3', 'NOT_IMPORTED',
        true, year + '-01-01T00:00:00+09:00', year + '-01-01T00:00:00+09:00'
      ]);
    }
    masterSheet('クレカ取引ログ').getRange(2, 1, txRows.length, 49).setValues(txRows);
    destSheet('dest1').getRange(2, 1, destRows.length, 10).setValues(destRows);
    if (reviewRows.length) {
      masterSheet('要確認').getRange(2, 1, reviewRows.length, 32).setValues(reviewRows);
    }
    [2026, 2027].forEach((year) => {
      const rows = indexByYear[year];
      if (!rows.length) return;
      txidxSpreadsheet().insertSheet(indexSheetName('C001', year), {
        values: [['取引ID完全値', '顧客ID', 'ファイルID', '出現順', '取引同一性ハッシュ',
          '明細内容ハッシュ', 'hashVersion', 'freee取込状態', '有効', '登録日時', '最終更新日時']]
          .concat(rows),
        maxRows: rows.length + 3, maxColumns: 11
      });
    });
    world.bulkCount = count;
    world.indexYearCounts = {2026: indexByYear[2026].length, 2027: indexByYear[2027].length};
    return world;
  }

  // ================= T12 =================
  test('reimport T12: read round trips stay flat; batchUpdate divisions, 300-row marker size and 301 limit', () => {
    const readsBySize = {};
    const counts = [5, 60, 300];
    counts.forEach((count) => {
      const world = bulkWorld(count);
      const p = preview(world);
      assert.equal(p.ok, true);
      assert.deepEqual(p.blockers, []);
      assert.equal(p.counts.transactions, count);
      assert.equal(p.counts.rowsToClear, count);
      assert.equal(p.counts.openReviews, count);
      gas.stubs.resetApiCallCounts();
      const realWriteMarker = gas.context.writeReimportMarker_;
      let maxMarkerBytes = 0;
      const result = withMocks({
        writeReimportMarker_(marker) {
          maxMarkerBytes = Math.max(maxMarkerBytes,
            Buffer.byteLength(JSON.stringify(marker), 'utf8'));
          return realWriteMarker.call(this, marker);
        }
      }, () => runReimport(world, p.token));
      assert.equal(result.ok, true, JSON.stringify(result));
      readsBySize[count] = result.reads;
      const indexCalls = Math.ceil(world.indexYearCounts[2026] / 200) +
        Math.ceil(world.indexYearCounts[2027] / 200);
      const txlogCalls = Math.ceil(count / 100);
      const reviewCalls = Math.ceil(count / 80);
      const destRanges = count * 9;
      const destCalls = Math.ceil(destRanges / 5000);
      // 固定の 3 回: HASH の内容ハッシュ消去 1、STATE の 2 段階遷移 2。
      const expected = indexCalls + txlogCalls + reviewCalls + destCalls + 3;
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, expected,
        'count=' + count + ' index=' + indexCalls + ' txlog=' + txlogCalls +
        ' review=' + reviewCalls + ' dest=' + destCalls);
      if (count === 300) {
        assert.ok(maxMarkerBytes <= 8500, 'marker bytes=' + maxMarkerBytes);
      }
    });
    assert.equal(readsBySize[5], readsBySize[60]);
    assert.equal(readsBySize[60], readsBySize[300]);

    const world301 = bulkWorld(301);
    const p301 = preview(world301);
    assert.equal(p301.ok, true);
    const blocker = p301.blockers.find((item) => item.code === 'TOO_MANY_TRANSACTIONS');
    assert.ok(blocker, JSON.stringify(p301.blockers));
    const before = captureTables({destIds: [world301.destId]});
    const result301 = runReimport(world301, p301.token);
    assert.equal(result301.ok, false);
    assert.equal(result301.code, 'TOO_MANY_TRANSACTIONS');
    assert.deepEqual(captureTables({destIds: [world301.destId]}), before);
    assert.equal(readMarkerRaw(world301.fileId), null);
    assert.deepEqual(call('activeLeases_', []), []);
  });

  const STOP_POINTS = [
    'REIMPORT_AFTER_MARKER', 'REIMPORT_AFTER_INDEX', 'REIMPORT_AFTER_TXLOG',
    'REIMPORT_AFTER_REVIEWS', 'REIMPORT_AFTER_AUDIT', 'REIMPORT_AFTER_CLEAR',
    'REIMPORT_AFTER_HASH', 'REIMPORT_AFTER_CANCELED', 'REIMPORT_AFTER_DISCOVERED',
    'REIMPORT_AFTER_LEASE_RELEASE'
  ];

  function withFault(points, fn) {
    gas.evaluate('SETTINGS.FAULT_INJECTION = ' + JSON.stringify(points) + ';' +
      'resetFaultInjectionCache_();');
    try {
      return fn();
    } finally {
      gas.evaluate('SETTINGS.FAULT_INJECTION = null; resetFaultInjectionCache_();');
    }
  }

  function parseMarker(fileId) {
    const raw = readMarkerRaw(fileId);
    assert.ok(raw, 'marker must exist');
    return JSON.parse(String(raw));
  }

  // ================= T13 =================
  test('reimport T13: an exception stop leaves a resumable marker and resume finishes the T2 state', () => {
    // BEFORE_MARKER: the exception surfaces, no marker and no lease remain.
    {
      const world = twoTxWorld();
      const p = preview(world);
      const before = captureTables({destIds: [world.destId]});
      gas.stubs.resetPropertyCallCounts();
      gas.stubs.resetApiCallCounts();
      const error = withFault({REIMPORT_BEFORE_MARKER: true},
        () => caught(() => runReimport(world, p.token)));
      assert.ok(error);
      assert.equal(error.code, 'FAULT_INJECTED');
      assert.equal(readMarkerRaw(world.fileId), null);
      assert.equal(call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1').length, 0);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
      const release = auditRows().filter((row) => String(row[2]) === 'LEASE_RELEASE');
      assert.equal(release.length, 1);
      assert.equal(release[0][11], 'REIMPORT_DONE');
    }

    for (const point of STOP_POINTS) {
      const world = twoTxWorld();
      const p = preview(world);
      const first = withFault({[point]: true}, () => runReimport(world, p.token));
      assert.equal(first.ok, false, point);
      assert.equal(first.code, 'INTERRUPTED', point);
      const marker = parseMarker(world.fileId);
      assert.equal(marker.runningSince, null, point + ' runningSince must be cleared');
      assert.equal(marker.lastCode, 'FAULT_INJECTED', point);
      const leases = call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1');
      if (point === 'REIMPORT_AFTER_LEASE_RELEASE') {
        assert.equal(leases.length, 0, point + ' leaves only the marker');
      } else {
        assert.equal(leases.length, 1, point + ' lease must remain');
        assert.equal(leases[0].runId, marker.opId, point);
      }
      const p2 = preview(world);
      assert.equal(p2.ok, true, point);
      assert.equal(p2.resume, true, point);
      assert.equal(p2.step, marker.step, point);
      assert.equal(p2.token, marker.opId, point);
      assert.equal(p2.running, false, point);
      assert.equal(p2.requiresFreeeConfirmation, false, point);
      assert.deepEqual(p2.blockers, [], point);
      assert.equal(typeof p2.counts.transactions, 'number', point);
      const second = runReimport(world, p2.token);
      assertTwoTxReimported(world, second, {resumed: true});
      assertAuditShape(marker.opId, [TXA, TXB]);
    }
  });

  // ================= T14 =================
  test('reimport T14: a forced kill keeps runningSince, blocks with STILL_RUNNING, then resumes after the threshold', () => {
    const realDateNow = Date.now;
    const threshold = evaluate('leaseForceReleaseMinSeconds_()');
    try {
      for (const point of STOP_POINTS) {
        const world = twoTxWorld();
        const p = preview(world);
        const base = realDateNow();
        let now = base;
        Date.now = () => now;
        const first = withFault({[point]: true, REIMPORT_EXIT_HANDLER: true},
          () => runReimport(world, p.token));
        assert.equal(first.ok, false, point);
        assert.equal(first.code, 'INTERRUPTED', point);
        const marker = parseMarker(world.fileId);
        assert.equal(typeof marker.runningSince, 'string', point + ' runningSince stays');
        assert.ok(marker.runningSince.length > 0, point);
        const leases = call('activeLeases_', []).filter((lease) =>
          String(lease.fileId) === 'file1');
        assert.equal(leases.length, point === 'REIMPORT_AFTER_LEASE_RELEASE' ? 0 : 1, point);

        const p1 = preview(world);
        assert.equal(p1.ok, true, point);
        assert.equal(p1.resume, true, point);
        assert.equal(p1.running, true, point);
        assert.ok(p1.waitMinutes >= 1, point);
        const blocked = captureNoWrite(world, () => runReimport(world, p1.token));
        assert.equal(blocked.ok, false, point);
        assert.equal(blocked.code, 'STILL_RUNNING', point);
        assert.equal(blocked.waitMinutes, p1.waitMinutes, point);

        now = base + threshold * 1000 + 1000;
        const p2 = preview(world);
        assert.equal(p2.ok, true, point);
        assert.equal(p2.resume, true, point);
        assert.equal(p2.running, false, point);
        assert.equal(p2.waitMinutes, 0, point);
        const resumed = runReimport(world, p2.token);
        assertTwoTxReimported(world, resumed, {resumed: true});
        assertAuditShape(marker.opId, [TXA, TXB]);
      }
    } finally {
      Date.now = realDateNow;
    }
  });

  // ================= T15 =================
  test('reimport T15: a row freed by ROWS and used by another file is never touched on resume', () => {
    const world = twoTxWorld();
    const p = preview(world);
    const first = withFault({REIMPORT_AFTER_CLEAR: true}, () => runReimport(world, p.token));
    assert.equal(first.ok, false);
    assert.equal(first.code, 'INTERRUPTED');
    const marker = parseMarker(world.fileId);
    assert.equal(marker.step, 'ROWS');
    assert.equal(marker.runningSince, null);
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 2, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 3, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));

    // 空いた行をほかのファイルの取引が使った。
    setDestRow(2, {txId: 'TX_OTHER_15', b: '2025-12-15', f: DICT_PARTNER,
      i: '仕入れ', k: '架空ストアZ', m: 5000, g: '課税10%', l: '', c: 'A015'});
    const otherTxRow = addTx({
      id: 'TX_OTHER_15', fileId: 'file2', status: 'COMMITTED', destRow: 2,
      sourceRow: 9, planned: {b: '2025-12-15', f: DICT_PARTNER, i: '仕入れ',
        k: '架空ストアZ', m: 5000, g: '課税10%', c: 'A015'},
      verified: {b: '2025-12-15', f: DICT_PARTNER, i: '仕入れ',
        k: '架空ストアZ', m: 5000, g: '課税10%', c: 'A015'}
    });
    const otherIndexRow = addIndexRow('TX_OTHER_15', 'C001', 'file2', 2026,
      {freeeStatus: 'NOT_IMPORTED'});

    const destRow2Before = plain(destSheet('dest1').getRange(2, 1, 1, 10).getValues());
    const otherTxBefore = plain(masterSheet('クレカ取引ログ').getRange(otherTxRow, 1, 1, 49).getValues());
    const otherIndexBefore = plain(txidxSpreadsheet().getSheetByName('TXIDX_C001_2026')
      .getRange(otherIndexRow, 1, 1, 11).getValues());

    const p2 = preview(world);
    assert.equal(p2.ok, true);
    assert.equal(p2.resume, true);
    assert.equal(p2.step, 'ROWS');
    const second = runReimport(world, p2.token);
    assert.equal(second.ok, true);
    assert.equal(call('getFileState', ['file1']), 'DISCOVERED');
    assert.equal(readMarkerRaw('file1'), null);
    assert.deepEqual(call('activeLeases_', []), []);

    assert.deepEqual(plain(destSheet('dest1').getRange(2, 1, 1, 10).getValues()), destRow2Before,
      'another file row must be untouched');
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 3, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.deepEqual(plain(masterSheet('クレカ取引ログ')
      .getRange(otherTxRow, 1, 1, 49).getValues()), otherTxBefore);
    assert.deepEqual(plain(txidxSpreadsheet().getSheetByName('TXIDX_C001_2026')
      .getRange(otherIndexRow, 1, 1, 11).getValues()), otherIndexBefore);
    assertAuditShape(marker.opId, [TXA, TXB]);
  });

  // ================= T16 =================
  test('reimport T16: residual values after clearing stop with DESTINATION_VALUE_MISMATCH until a person empties the row', () => {
    for (const [label, column] of [['L', 9], ['M', 6], ['C', 10], ['G', 8]]) {
      const world = oneTxWorld();
      const p = preview(world);
      const valuesObject = gas.context.Sheets.Spreadsheets.Values;
      const originalBatch = valuesObject.batchUpdate;
      let injected = false;
      valuesObject.batchUpdate = function(request, spreadsheetId) {
        const reply = originalBatch.call(valuesObject, request, spreadsheetId);
        if (!injected && String(spreadsheetId) === 'dest1' && request && Array.isArray(request.data) &&
            request.data.some((item) => String(item.range).indexOf("'入力用シート'!") === 0 &&
              item.values && item.values[0] && item.values[0][0] === '')) {
          injected = true;
          destSheet('dest1').getRange(2, column).setValue('残留-' + label);
        }
        return reply;
      };
      let first;
      try {
        first = runReimport(world, p.token);
      } finally {
        valuesObject.batchUpdate = originalBatch;
      }
      assert.equal(injected, true, label);
      assert.equal(first.ok, false, label);
      assert.equal(first.code, 'INTERRUPTED', label);
      assert.equal(first.detailCode, 'DESTINATION_VALUE_MISMATCH', label);
      assert.deepEqual(first.rows, [2], label);
      assert.equal(cell(destSheet('dest1'), 2, column), '残留-' + label);

      const residualBefore = plain(destSheet('dest1').getRange(1, 1, 4, 10).getValues());
      gas.stubs.resetApiCallCounts();
      const p2 = preview(world);
      assert.equal(p2.ok, true, label);
      assert.equal(p2.resume, true, label);
      const second = withMocks({}, () => runReimport(world, p2.token));
      assert.equal(second.ok, false, label);
      assert.equal(second.code, 'INTERRUPTED', label);
      assert.equal(second.detailCode, 'DESTINATION_VALUE_MISMATCH', label);
      assert.deepEqual(second.rows, [2], label);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0,
        'the destination must not be written when a residual value remains');
      assert.deepEqual(plain(destSheet('dest1').getRange(1, 1, 4, 10).getValues()), residualBefore,
        label);
      assert.equal(parseMarker('file1').step, 'ROWS', label);
      assert.equal(call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1').length, 1, label);

      // 人が残留値を消せば続きで終わる。
      destSheet('dest1').getRange(2, column).setValue('');
      const p3 = preview(world);
      assert.equal(p3.ok, true, label);
      assert.equal(p3.resume, true, label);
      const third = runReimport(world, p3.token);
      assert.equal(third.ok, true, label + ' ' + JSON.stringify(third));
      assert.equal(call('getFileState', ['file1']), 'DISCOVERED', label);
      assert.equal(readMarkerRaw('file1'), null, label);
      assert.deepEqual(call('activeLeases_', []), [], label);
      assert.deepEqual(reachableRowValues(destSheet('dest1'), 2, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
        blank(9), label);
      assert.equal(cell(masterSheet('クレカ取引ログ'), world.txRow, 10), 'CANCELED', label);
      assert.equal(cell(masterSheet('クレカ取引ログ'), world.txRow, 42), false, label);
      assert.equal(cell(masterSheet('クレカ取引ログ'), world.txRow, 43), 'CANCEL_REPROCESS', label);
      assert.equal(sheetValues(txidxSpreadsheet().getSheetByName('TXIDX_C001_2026'))[1][8], false, label);
      assert.equal(call('verifyChain', ['FULL']).ok, true, label);
    }
  });

  // ================= T17 =================
  test('reimport T17: terminal transactions are invalidated, remaining rows cleared, other rows untouched and IDs reusable', () => {
    const world = setupDirect({txRows: 20, destRows: 20, auditRows: 30, reviewRows: 10});
    seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
      submittedContentHash: 'submitted-hash-old'});
    const ids = ['TX_T17_EXCLUDED', 'TX_T17_PRIOR', 'TX_T17_DELETED',
      'TX_T17_REMAIN', 'TX_T17_REUSED'];
    // 1: 人が対象外にした取引（行は空）
    addTx({id: ids[0], status: 'CANCELED', destRow: 2, sourceRow: 2});
    addReview({reviewId: 'RV_T17', status: 'EXCLUDED', reviewType: 'PRIOR_YEAR',
      fullTxId: ids[0], excludeReason: 'REVIEWER_JUDGEMENT'});
    // 2: 前年分（転記先なし）
    addTx({id: ids[1], status: 'CANCELED', destId: '', destSheet: '', destRow: '', sourceRow: 3});
    // 3: DELETED_ACCEPTED（行は無い）
    addTx({id: ids[2], status: 'DELETED_ACCEPTED', destRow: 3, sourceRow: 4});
    // 4: CANCELED で ID が行に残っている
    addTx({id: ids[3], status: 'CANCELED', destRow: 4, sourceRow: 5});
    setDestRow(4, {txId: ids[3], b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアD', m: 4000, g: '課税10%', l: '', c: 'A004'});
    // 5: DELETED_ACCEPTED の AE の行がほかの取引に使われている
    addTx({id: ids[4], status: 'DELETED_ACCEPTED', destRow: 5, sourceRow: 6});
    setDestRow(5, {txId: 'TX_T17_OTHER', b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアE', m: 5000, g: '課税10%', l: '', c: 'A005'});
    ids.forEach((id, index) => {
      addIndexRow(id, 'C001', 'file1', 2026, {freeeStatus: 'NOT_IMPORTED'});
    });

    const row5Before = plain(destSheet('dest1').getRange(5, 1, 1, 10).getValues());
    const p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    assert.deepEqual(p.blockers, []);
    assert.equal(p.counts.rowsToClear, 1);
    assert.equal(p.counts.alreadyEmpty, 2);
    assert.equal(p.counts.noRow, 2);
    assert.equal(p.counts.terminalRows, 1);
    assert.equal(p.counts.canceledOrDeleted, 5);

    const result = runReimport(world, p.token);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.canceled, 5);
    assert.equal(result.rowsCleared, 1);
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 4, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 2, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 3, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.deepEqual(plain(destSheet('dest1').getRange(5, 1, 1, 10).getValues()), row5Before);
    const txlog = sheetValues(masterSheet('クレカ取引ログ'));
    ids.forEach((id, index) => {
      const row = txlog[index + 1];
      assert.equal(String(row[0]), id);
      assert.equal(row[41], false, id + ' must be invalidated');
      assert.equal(row[42], 'CANCEL_REPROCESS', id);
      if (index === 2 || index === 4) assert.equal(row[9], 'DELETED_ACCEPTED', id + ' J unchanged');
      else assert.equal(row[9], 'CANCELED', id);
    });
    const indexRows = sheetValues(txidxSpreadsheet().getSheetByName('TXIDX_C001_2026'));
    for (let r = 1; r < indexRows.length; r += 1) {
      if (ids.indexOf(String(indexRows[r][0])) >= 0) assert.equal(indexRows[r][8], false);
    }
    assert.equal(call('getFileState', ['file1']), 'DISCOVERED');
    assert.deepEqual(call('getTransactionsForFile_', ['file1']), []);

    // 再登録できる（同じ ID で新しく有効な行を作れる）。
    const registered = call('registerPrepared', [ids.map((id) => ({
      fullTxId: id, customerId: 'C001', fileId: 'file1', sourceRow: 2, formatId: 'fmt1',
      plannedFinalStatus: 'COMMITTED', partnerResolutionStatus: 'RESOLVED_WITH_PARTNER',
      originalDate: '2025-12-10', originalMerchant: '架空ストアD', originalAmount: 1000,
      originalPurpose: '仕入れ',
      planned: {b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ', k: '架空ストアD', m: 1000},
      identityHash: 'i'.repeat(64), contentHash: 'c'.repeat(64), occurrenceIndex: 0,
      transactionIdVersion: '2', hashVersion: '3'
    })), 'RUN_NEW']);
    assert.equal(registered.registered, true);
    const active = call('getTransactionsForFile_', ['file1']);
    assert.equal(active.length, 5);
    assert.deepEqual(active.map((tx) => tx.fullTxId).sort(), ids.slice().sort());
  });

  // ================= T18 =================
  test('reimport T18: transaction index checks block mismatches and invalidate both year sheets without touching old generations', () => {
    // 有効な行が 0（初めから欠けている）
    let world = oneTxWorld({index: false});
    ensureIndexSheet('C001', 2026, 10);
    expectPreviewBlocker(world, 'TX_INDEX_MISMATCH');

    // 2 つ
    world = oneTxWorld();
    addIndexRow(TXA, 'C001', 'file1', 2026);
    expectPreviewBlocker(world, 'TX_INDEX_MISMATCH');

    // 顧客違い
    world = oneTxWorld({index: false});
    addIndexRow(TXA, 'C001', 'file1', 2026, {indexCustomerId: 'C999'});
    expectPreviewBlocker(world, 'TX_INDEX_MISMATCH');

    // 年が registeredAt から作れない
    world = oneTxWorld();
    masterSheet('クレカ取引ログ').getRange(world.txRow, 44).setValue('bad-date');
    expectPreviewBlocker(world, 'TX_INDEX_MISMATCH');

    // シートが無い
    world = oneTxWorld({index: false});
    expectPreviewBlocker(world, 'TX_INDEX_MISMATCH');

    // 2 年に分かれる取引は両方のシートで無効になり、過去の世代の無効な行は変わらない
    world = setupDirect({txRows: 10, destRows: 12, auditRows: 20});
    seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
      submittedContentHash: 'submitted-hash-old'});
    const id2026 = 'TX_T18_A';
    const id2027 = 'TX_T18_B';
    setDestRow(2, {txId: id2026, b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアA', m: 1000, g: '課税10%', l: '', c: 'A001'});
    setDestRow(3, {txId: id2027, b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアB', m: 2000, g: '課税10%', l: '', c: 'A002'});
    addTx({id: id2026, status: 'COMMITTED', destRow: 2, sourceRow: 2,
      registeredAt: '2026-01-01T00:00:00+09:00'});
    addTx({id: id2027, status: 'COMMITTED', destRow: 3, sourceRow: 3,
      registeredAt: '2027-01-01T00:00:00+09:00'});
    addIndexRow(id2026, 'C001', 'file1', 2026, {freeeStatus: 'NOT_IMPORTED'});
    const oldRowNumber2026 = addIndexRow(id2026, 'C001', 'file1', 2026, {
      freeeStatus: 'NOT_IMPORTED', active: false,
      updatedAt: '2000-01-01T00:00:00+09:00'
    });
    addIndexRow(id2027, 'C001', 'file1', 2027, {freeeStatus: 'NOT_IMPORTED'});
    const oldRowBefore = plain(txidxSpreadsheet().getSheetByName('TXIDX_C001_2026')
      .getRange(oldRowNumber2026, 1, 1, 11).getValues());
    const p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    assert.deepEqual(p.blockers, []);
    const result = runReimport(world, p.token);
    assert.equal(result.ok, true, JSON.stringify(result));
    const sheet2026 = txidxSpreadsheet().getSheetByName('TXIDX_C001_2026');
    const sheet2027 = txidxSpreadsheet().getSheetByName('TXIDX_C001_2027');
    assert.equal(cell(sheet2026, 2, 9), false);
    assert.equal(cell(sheet2027, 2, 9), false);
    assert.deepEqual(plain(sheet2026.getRange(oldRowNumber2026, 1, 1, 11).getValues()),
      oldRowBefore, 'inactive old generation row must not change');
  });

  // ================= T19 =================
  test('reimport T19: transaction-log batches never split a transaction and a J-only CANCELED row is accepted on resume', () => {
    const world = bulkWorld(101);
    const p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    const valuesObject = gas.context.Sheets.Spreadsheets.Values;
    const originalBatch = valuesObject.batchUpdate;
    let txlogCalls = 0;
    valuesObject.batchUpdate = function(request, spreadsheetId) {
      if (request && Array.isArray(request.data) &&
          request.data.some((item) => String(item.range).indexOf("'クレカ取引ログ'!") === 0)) {
        txlogCalls += 1;
        if (txlogCalls === 2) throw new Error('FAULT_TXLOG_SECOND_BATCH');
      }
      return originalBatch.call(valuesObject, request, spreadsheetId);
    };
    let first;
    try {
      first = runReimport(world, p.token);
    } finally {
      valuesObject.batchUpdate = originalBatch;
    }
    assert.equal(txlogCalls, 2);
    assert.equal(first.ok, false);
    assert.equal(first.code, 'INTERRUPTED');
    const marker = parseMarker(world.fileId);
    assert.equal(marker.step, 'LOG');

    const txlog = masterSheet('クレカ取引ログ');
    // 1 回目に書けた 100 件は 3 範囲とも書けている。
    for (let row = 2; row <= 101; row += 1) {
      assert.equal(cell(txlog, row, 10), 'CANCELED', 'row ' + row);
      assert.equal(cell(txlog, row, 42), false, 'row ' + row);
      assert.equal(cell(txlog, row, 43), 'CANCEL_REPROCESS', 'row ' + row);
      assert.notEqual(String(cell(txlog, row, 45)), '', 'row ' + row);
    }
    // 101 件目は 1 範囲も書かれていない。
    assert.equal(cell(txlog, 102, 10), 'REVIEW_REQUIRED');
    assert.equal(cell(txlog, 102, 42), true);
    assert.equal(cell(txlog, 102, 43), '');
    assert.equal(cell(txlog, 102, 45), '');
    // ハーネスで「有効のまま J だけ CANCELED」の行を作る。
    txlog.getRange(2, 42).setValue(true);
    txlog.getRange(2, 43).setValue('');

    const p2 = preview(world);
    assert.equal(p2.ok, true);
    assert.equal(p2.resume, true);
    assert.equal(p2.step, 'LOG');
    const second = runReimport(world, p2.token);
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.canceled, 101);
    assert.equal(second.rowsCleared, 101);
    assert.equal(second.reviewsClosed, 101);
    for (let row = 2; row <= 102; row += 1) {
      assert.equal(cell(txlog, row, 10), 'CANCELED', 'row ' + row);
      assert.equal(cell(txlog, row, 42), false, 'row ' + row);
      assert.equal(cell(txlog, row, 43), 'CANCEL_REPROCESS', 'row ' + row);
    }
    const dest = destSheet('dest1');
    for (let row = 2; row <= 102; row += 1) {
      assert.deepEqual(reachableRowValues(dest, row, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
        blank(9), 'dest row ' + row);
    }
    const audit = auditRows();
    const cancels = audit.filter((row) => String(row[2]) === 'CANCEL');
    assert.equal(cancels.length, 101);
    assert.equal(new Set(cancels.map((row) => row[0])).size, 101);
    assert.equal(call('verifyChain', ['FULL']).ok, true);
    assert.equal(call('getFileState', ['file1']), 'DISCOVERED');
  });

  function validMarker(overrides = {}) {
    return Object.assign({
      v: 2, opId: 'RI_stale_op', customerId: 'C001', fileId: 'file1',
      fromState: 'REVIEW_WAIT', actor: 'owner@example.com', role: 'SYSTEM_ADMIN',
      at: '2026-01-01T00:00:00+09:00', runningSince: null, lastCode: null,
      dest: {id: 'dest1', sheet: '入力用シート'},
      cols: [2, 3, 4, 5, 6, 7, 8, 9, 10], step: 'LOG',
      tx: [[2, 2, 2]],
      counts: {transactions: 1, rowsToClear: 1, openReviews: 0},
      done: {rowsCleared: 0, reviewsClosed: 0}, processRunId: null
    }, overrides);
  }

  // ================= T20 =================
  test('reimport T20: broken markers, mismatched state and changed columns give REIMPORT_PENDING_BROKEN', () => {
    const freshWorld = setupDirect();
    seedProcess(freshWorld, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME});
    const context = makeContext(freshWorld);
    const before = captureTables({destIds: [freshWorld.destId]});

    const invalidRaw = ['{not json', 'null', '[]'];
    invalidRaw.forEach((raw) => {
      setMarkerRaw('file1', raw);
      gas.stubs.resetPropertyCallCounts();
      const p = call('reimportPreview_', ['C001', 'file1', context]);
      assert.equal(p.ok, false, raw);
      assert.equal(p.code, 'REIMPORT_PENDING_BROKEN', raw);
      const r = call('reimportRun_', ['C001', 'file1', context,
        {token: 'x', notImportedToFreee: false}]);
      assert.equal(r.ok, false, raw);
      assert.equal(r.code, 'REIMPORT_PENDING_BROKEN', raw);
      assert.equal(gas.stubs.getPropertyWrites().length, 0, raw);
      assert.equal(readMarkerRaw('file1'), raw);
    });

    const shapeCases = [
      ['v', (m) => { m.v = 1; return m; }],
      ['opId', (m) => { m.opId = 'X_1'; return m; }],
      ['fileId', (m) => { m.fileId = 'file2'; return m; }],
      ['customerId', (m) => { m.customerId = ''; return m; }],
      ['fromState', (m) => { m.fromState = 'DISCOVERED'; return m; }],
      ['step', (m) => { m.step = 'DONE'; return m; }],
      ['tx-not-array', (m) => { m.tx = 'x'; return m; }],
      ['tx-length', (m) => { m.tx = [[2, 2]]; return m; }],
      ['tx-non-integer', (m) => { m.tx = [[2, '2', 2]]; return m; }],
      ['tx-row-small', (m) => { m.tx = [[1, 0, 0]]; return m; }],
      ['tx-row-negative', (m) => { m.tx = [[2, -1, 0]]; return m; }],
      ['tx-status-range', (m) => { m.tx = [[2, 0, 6]]; return m; }],
      ['tx-order', (m) => { m.tx = [[3, 0, 1], [2, 0, 1]]; return m; }],
      ['tx-duplicate', (m) => { m.tx = [[2, 0, 1], [2, 0, 1]]; return m; }],
      ['dest-not-object', (m) => { m.dest = 'oops'; return m; }],
      ['dest-empty-id', (m) => { m.dest = {id: '', sheet: '入力用シート'}; return m; }],
      ['dest-empty-sheet', (m) => { m.dest = {id: 'dest1', sheet: ''}; return m; }],
      ['dest-missing', (m) => { delete m.dest; return m; }],
      ['dest-null-with-row', (m) => { m.dest = null; m.cols = []; m.tx = [[2, 2, 2]]; return m; }],
      ['dest-null-with-cols', (m) => { m.dest = null; m.cols = [2]; m.tx = [[2, 0, 2]]; return m; }],
      ['cols-empty', (m) => { m.cols = []; return m; }],
      ['cols-nonpositive', (m) => { m.cols = [0, 2]; return m; }],
      ['cols-unsorted', (m) => { m.cols = [5, 2]; return m; }],
      ['counts-negative', (m) => { m.counts = {transactions: -1, rowsToClear: 1, openReviews: 0}; return m; }],
      ['done-float', (m) => { m.done = {rowsCleared: 0, reviewsClosed: 1.5}; return m; }],
      ['runningSince-number', (m) => { m.runningSince = 123; return m; }],
      ['lastCode-number', (m) => { m.lastCode = 7; return m; }],
      ['processRunId-number', (m) => { m.processRunId = 7; return m; }]
    ];
    shapeCases.forEach(([name, mutate]) => {
      const marker = mutate(validMarker());
      setMarkerRaw('file1', marker);
      gas.stubs.resetPropertyCallCounts();
      const p = call('reimportPreview_', ['C001', 'file1', context]);
      assert.equal(p.ok, false, name);
      assert.equal(p.code, 'REIMPORT_PENDING_BROKEN', name);
      const r = call('reimportRun_', ['C001', 'file1', context,
        {token: 'x', notImportedToFreee: false}]);
      assert.equal(r.ok, false, name);
      assert.equal(r.code, 'REIMPORT_PENDING_BROKEN', name);
      assert.equal(gas.stubs.getPropertyWrites().length, 0, name);
    });
    assert.deepEqual(captureTables({destIds: [freshWorld.destId]}), before);

    // 顧客違いの印
    setMarkerRaw('file1', validMarker({customerId: 'C999'}));
    gas.stubs.resetPropertyCallCounts();
    assert.equal(call('reimportPreview_', ['C001', 'file1', context]).code,
      'REIMPORT_PENDING_BROKEN');
    assert.equal(call('reimportRun_', ['C001', 'file1', context,
      {token: 'x', notImportedToFreee: false}]).code, 'REIMPORT_PENDING_BROKEN');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);

    // 印の step が LOG・ROWS・HASH なのに状態が fromState でない
    for (const step of ['LOG', 'ROWS', 'HASH']) {
      const w = setupDirect();
      seedProcess(w, {state: 'COMPLETED', originalFileName: PREFIXED_NAME});
      const marker = validMarker({step: step, runningSince: null});
      setMarkerRaw('file1', marker);
      const snapBefore = captureTables({destIds: [w.destId]});
      gas.stubs.resetApiCallCounts();
      const r = runReimport(w, marker.opId);
      assert.equal(r.ok, false, step);
      assert.equal(r.code, 'REIMPORT_PENDING_BROKEN', step);
      assert.equal(r.detailCode, 'FILE_STATE', step);
      assert.deepEqual(captureTables({destIds: [w.destId]}), snapBefore, step);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0, step);
      const stored = parseMarker('file1');
      assert.equal(stored.runningSince, null, step);
      assert.equal(stored.lastCode, 'FILE_STATE', step);
      const leases = call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1');
      assert.equal(leases.length, 1, step + ' lease must remain');
      assert.equal(leases[0].runId, marker.opId, step);
    }

    // 顧客マスターの列対応が印の cols と違う → COLUMNS
    {
      const w = setupDirect();
      seedProcess(w, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME});
      const marker = validMarker({step: 'ROWS', cols: [2, 3], tx: [],
        counts: {transactions: 0, rowsToClear: 0, openReviews: 0}});
      setMarkerRaw('file1', marker);
      const snapBefore = captureTables({destIds: [w.destId]});
      gas.stubs.resetApiCallCounts();
      const r = runReimport(w, marker.opId);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'REIMPORT_PENDING_BROKEN');
      assert.equal(r.detailCode, 'COLUMNS');
      assert.deepEqual(captureTables({destIds: [w.destId]}), snapBefore);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
      assert.equal(parseMarker('file1').lastCode, 'COLUMNS');
    }
  });

  // ================= T20b (L1) =================
  test('reimport T20b: a columns exception on resume gives REIMPORT_PENDING_BROKEN and clears runningSince', () => {
    const world = twoTxWorld();
    setMarkerRaw('file1', validMarker({step: 'ROWS',
      runningSince: '2026-01-01T00:00:00+09:00'}));
    const before = captureTables({destIds: [world.destId]});
    const realSorted = gas.context.reimportSortedCols_;
    let first;
    let second;
    try {
      gas.context.reimportSortedCols_ = function() {
        throw new TypeError('mapped column missing');
      };
      const p = preview(world);
      assert.equal(p.ok, true, JSON.stringify(p));
      assert.equal(p.resume, true);
      assert.equal(p.step, 'ROWS');
      gas.stubs.resetPropertyCallCounts();
      gas.stubs.resetApiCallCounts();
      first = runReimport(world, p.token);
      assert.equal(first.ok, false);
      assert.equal(first.code, 'REIMPORT_PENDING_BROKEN');
      assert.equal(first.detailCode, 'COLUMNS');
      const stored = parseMarker('file1');
      assert.equal(stored.runningSince, null);
      assert.equal(stored.lastCode, 'COLUMNS');
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
      second = runReimport(world, p.token);
    } finally {
      gas.context.reimportSortedCols_ = realSorted;
    }
    assert.equal(second.ok, false);
    assert.notEqual(second.code, 'STILL_RUNNING');
    assert.equal(second.code, 'REIMPORT_PENDING_BROKEN');
    assert.equal(second.detailCode, 'COLUMNS');
  });

  // ================= T20c (L6) =================
  test('reimport T20c: STATE with null processRunId, an invalid runningSince, and a future runningSince', () => {
    const world = twoTxWorld();
    const context = makeContext(world);
    const before = captureTables({destIds: [world.destId]});

    // (a) step STATE なのに processRunId が null → broken。状態も印も変えない。
    {
      const marker = validMarker({step: 'STATE', runningSince: null, processRunId: null});
      setMarkerRaw('file1', marker);
      const rawBefore = String(readMarkerRaw('file1'));
      gas.stubs.resetPropertyCallCounts();
      const p = call('reimportPreview_', ['C001', 'file1', context]);
      assert.equal(p.ok, false);
      assert.equal(p.code, 'REIMPORT_PENDING_BROKEN');
      const r = call('reimportRun_', ['C001', 'file1', context,
        {token: 'x', notImportedToFreee: false}]);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'REIMPORT_PENDING_BROKEN');
      assert.equal(call('getFileState', ['file1']), 'REVIEW_WAIT');
      assert.equal(readMarkerRaw('file1'), rawBefore);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
    }

    // (b) runningSince が日付でない → broken。
    {
      setMarkerRaw('file1', validMarker({step: 'LOG', runningSince: 'not-a-date'}));
      const rawBefore = String(readMarkerRaw('file1'));
      gas.stubs.resetPropertyCallCounts();
      const p = call('reimportPreview_', ['C001', 'file1', context]);
      assert.equal(p.ok, false);
      assert.equal(p.code, 'REIMPORT_PENDING_BROKEN');
      const r = call('reimportRun_', ['C001', 'file1', context,
        {token: 'x', notImportedToFreee: false}]);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'REIMPORT_PENDING_BROKEN');
      assert.equal(readMarkerRaw('file1'), rawBefore);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
    }

    // (c) runningSince が 1 時間先 → 待ちは threshold / 60 分以内。
    {
      const threshold = evaluate('leaseForceReleaseMinSeconds_()');
      const maxWait = Math.ceil(threshold / 60);
      const future = new Date(Date.now() + 3600 * 1000).toISOString();
      setMarkerRaw('file1', validMarker({step: 'LOG', runningSince: future}));
      gas.stubs.resetPropertyCallCounts();
      gas.stubs.resetApiCallCounts();
      const p = call('reimportPreview_', ['C001', 'file1', context]);
      assert.equal(p.ok, true);
      assert.equal(p.resume, true);
      assert.equal(p.running, true);
      assert.ok(p.waitMinutes >= 1 && p.waitMinutes <= maxWait, 'wait ' + p.waitMinutes);
      const r = call('reimportRun_', ['C001', 'file1', context,
        {token: p.token, notImportedToFreee: false}]);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'STILL_RUNNING');
      assert.ok(r.waitMinutes >= 1 && r.waitMinutes <= maxWait, 'wait ' + r.waitMinutes);
      assert.equal(r.waitMinutes, p.waitMinutes);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
    }
  });

  // ================= T21 =================
  test('reimport T21: a stale STATE marker after the file was reimported is cleaned up as ALREADY_DONE', () => {
    // (a) 状態 REVIEW_WAIT・有効な取引あり・runId が変わった形
    {
      const world = setupDirect({txRows: 20, destRows: 20, auditRows: 30, reviewRows: 10});
      seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
        runId: 'RUN_NEW', submittedContentHash: 'new-hash'});
      const txId = 'TX_T21_ACTIVE';
      setDestRow(2, {txId: txId, b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
        k: '架空ストアA', m: 1000, g: '課税10%', l: '', c: 'A001'});
      addTx({id: txId, status: 'COMMITTED', destRow: 2, sourceRow: 2,
        registeredAt: '2026-01-01T00:00:00+09:00'});
      addIndexRow(txId, 'C001', 'file1', 2026, {freeeStatus: 'NOT_IMPORTED'});
      addReview({reviewId: 'RV_T21', status: 'OPEN', reviewType: 'PARTNER',
        fullTxId: txId, fileId: 'file1', customerId: 'C001'});
      const marker = validMarker({opId: 'RI_stale_t21a', step: 'STATE',
        processRunId: 'RUN_1', tx: [[2, 2, 2]],
        counts: {transactions: 1, rowsToClear: 1, openReviews: 1}});
      setMarkerRaw('file1', marker);
      appendLeaseRow({leaseId: 'LEASE_T21_A', customerId: 'C001', fileId: 'file1',
        runId: marker.opId, owner: 'owner@example.com', purpose: 'WRITE_ONLY'});
      const before = captureTables({destIds: [world.destId]});
      const p = preview(world);
      assert.equal(p.ok, true);
      assert.equal(p.resume, true);
      assert.equal(p.step, 'STATE');
      const r = runReimport(world, p.token);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.code, 'ALREADY_DONE');
      assert.equal(r.canceled, 1);
      assert.equal(readMarkerRaw('file1'), null);
      assert.deepEqual(call('activeLeases_', []), []);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before,
        'ALREADY_DONE must change no business table or audit');
      assert.equal(call('getFileState', ['file1']), 'REVIEW_WAIT');
      assert.equal(call('getTransactionsForFile_', ['file1']).length, 1);
      assert.equal(call('getReviewById', ['RV_T21']).status, 'OPEN');
    }
    // (b) 状態 REVIEW_WAIT・取引 0（ファイル単位の要確認だけ）・内容ハッシュだけ入った形
    {
      const world = setupDirect({txRows: 10, destRows: 12, auditRows: 20, reviewRows: 10});
      seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
        runId: 'RUN_1', submittedContentHash: 'new-hash'});
      addReview({reviewId: 'RV_T21_FILE', status: 'OPEN', reviewType: 'DUPLICATE',
        fullTxId: '', fileId: 'file1', customerId: 'C001'});
      const marker = validMarker({opId: 'RI_stale_t21b', step: 'STATE',
        processRunId: 'RUN_1', tx: [], dest: null, cols: [],
        counts: {transactions: 0, rowsToClear: 0, openReviews: 1}});
      setMarkerRaw('file1', marker);
      appendLeaseRow({leaseId: 'LEASE_T21_B', customerId: 'C001', fileId: 'file1',
        runId: marker.opId, owner: 'owner@example.com', purpose: 'WRITE_ONLY'});
      const before = captureTables({destIds: [world.destId]});
      const p = preview(world);
      assert.equal(p.ok, true);
      assert.equal(p.resume, true);
      const r = runReimport(world, p.token);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.code, 'ALREADY_DONE');
      assert.equal(r.canceled, 0);
      assert.equal(readMarkerRaw('file1'), null);
      assert.deepEqual(call('activeLeases_', []), []);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
      assert.equal(call('getFileState', ['file1']), 'REVIEW_WAIT');
      assert.equal(call('getTransactionsForFile_', ['file1']).length, 0);
      assert.equal(call('getReviewById', ['RV_T21_FILE']).status, 'OPEN');
    }
  });

  // ================= T22 =================
  test('reimport T22: stale RI_ leases are released after the threshold; other leases conflict; lock timeout gives wait 1', () => {
    const realDateNow = Date.now;
    const threshold = evaluate('leaseForceReleaseMinSeconds_()');
    try {
      // RI_ のリースだけ残っている（印なし）
      let world = twoTxWorld();
      let base = realDateNow();
      let now = base;
      Date.now = () => now;
      appendLeaseRow({leaseId: 'LEASE_T22_RI', customerId: 'C001', fileId: 'file1',
        runId: 'RI_OLD_OP', owner: 'owner@example.com', purpose: 'WRITE_ONLY',
        lastHeartbeat: new Date(base).toISOString()});
      let p = preview(world);
      let conflict = captureNoWrite(world, () => runReimport(world, p.token));
      assert.equal(conflict.ok, false);
      assert.equal(conflict.code, 'LEASE_CONFLICT');
      assert.equal(conflict.staleLease, false);
      assert.ok(conflict.waitMinutes >= 1);
      assert.equal(call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1').length, 1);
      now = base + threshold * 1000 + 1000;
      const done = runReimport(world, p.token);
      assertTwoTxReimported(world, done, {expectRowsCleared: 2, expectReviewsClosed: 1});
      const releases = auditRows().filter((row) => String(row[2]) === 'LEASE_RELEASE');
      assert.ok(releases.some((row) => row[0] && row[11] === 'REIMPORT_STALE_LEASE'));
      assert.ok(releases.some((row) => row[11] === 'REIMPORT_DONE'));
      assert.deepEqual(call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1'), []);

      // ほかの操作のリース（runId が RI_ でない）は時間に関わらず衝突
      world = twoTxWorld();
      base = realDateNow();
      now = base;
      Date.now = () => now;
      appendLeaseRow({leaseId: 'LEASE_T22_OTHER', customerId: 'C001', fileId: 'file1',
        runId: 'RUN_OTHER_OP', owner: 'owner@example.com', purpose: 'WRITE_ONLY',
        lastHeartbeat: new Date(base - (threshold + 60) * 1000).toISOString()});
      p = preview(world);
      conflict = captureNoWrite(world, () => runReimport(world, p.token));
      assert.equal(conflict.ok, false);
      assert.equal(conflict.code, 'LEASE_CONFLICT');
      assert.equal(conflict.staleLease, true);
      assert.equal(conflict.waitMinutes, 0);
      now = base + threshold * 2000;
      const conflictAgain = captureNoWrite(world, () => runReimport(world, p.token));
      assert.equal(conflictAgain.code, 'LEASE_CONFLICT');
      assert.equal(conflictAgain.staleLease, true);
      assert.equal(call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1').length, 1);
      assert.equal(auditRows().filter((row) => String(row[2]) === 'LEASE_RELEASE').length, 0);
    } finally {
      Date.now = realDateNow;
    }

    // acquireLease がロックの待ちの時間切れで LEASE_CONFLICT を投げ、リースの行が無い
    const world = twoTxWorld();
    const p = preview(world);
    gas.stubs.getScriptLock().setTryLockResults([false]);
    const result = captureNoWrite(world, () => runReimport(world, p.token));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'LEASE_CONFLICT');
    assert.equal(result.staleLease, false);
    assert.equal(result.waitMinutes, 1);
    assert.deepEqual(call('activeLeases_', []), []);
  });

  // ================= T23 =================
  test('reimport T23: a pending destination-compaction marker throws before the marker and interrupts during resume', () => {
    // 印を書く前なら例外のまま・書込 0（リース以外）
    {
      const world = twoTxWorld();
      const p = preview(world);
      setProperty('DESTINATION_COMPACTION_PENDING', JSON.stringify({customerId: 'C001'}));
      try {
        const before = captureTables({destIds: [world.destId]});
        gas.stubs.resetPropertyCallCounts();
        gas.stubs.resetApiCallCounts();
        const error = caught(() => runReimport(world, p.token));
        assert.equal(error.code, 'DESTINATION_COMPACTION_PENDING');
        assert.deepEqual(captureTables({destIds: [world.destId]}), before);
        assert.equal(readMarkerRaw('file1'), null);
        assert.deepEqual(call('activeLeases_', []).filter((lease) =>
          String(lease.fileId) === 'file1'), []);
        assert.equal(gas.stubs.getPropertyWrites().length, 0);
        assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
      } finally {
        clearProperty('DESTINATION_COMPACTION_PENDING');
      }
    }
    // 続きの途中なら INTERRUPTED
    {
      const world = twoTxWorld();
      const p = preview(world);
      const first = withFault({REIMPORT_AFTER_CLEAR: true}, () => runReimport(world, p.token));
      assert.equal(first.code, 'INTERRUPTED');
      const marker = parseMarker('file1');
      assert.equal(marker.step, 'ROWS');
      setProperty('DESTINATION_COMPACTION_PENDING', JSON.stringify({customerId: 'C001'}));
      try {
        const before = captureTables({destIds: [world.destId]});
        gas.stubs.resetApiCallCounts();
        const p2 = preview(world);
        assert.equal(p2.ok, true);
        assert.equal(p2.resume, true);
        assert.equal(p2.step, 'ROWS');
        const second = runReimport(world, p2.token);
        assert.equal(second.ok, false);
        assert.equal(second.code, 'INTERRUPTED');
        assert.equal(second.detailCode, 'DESTINATION_COMPACTION_PENDING');
        assert.equal(second.step, 'ROWS');
        assert.deepEqual(captureTables({destIds: [world.destId]}), before);
        assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
        const stored = parseMarker('file1');
        assert.equal(stored.runningSince, null);
        assert.equal(stored.lastCode, 'DESTINATION_COMPACTION_PENDING');
        assert.equal(call('activeLeases_', []).filter((lease) =>
          String(lease.fileId) === 'file1').length, 1);
      } finally {
        clearProperty('DESTINATION_COMPACTION_PENDING');
      }
      // 印が消えれば続きから終わる。
      const p3 = preview(world);
      const third = runReimport(world, p3.token);
      assertTwoTxReimported(world, third, {resumed: true});
    }
  });

  // ================= T23b (M1) =================
  test('reimport T23b: the lease gate stops the resume at LOG, HASH and STATE', () => {
    for (const step of ['LOG', 'HASH', 'STATE']) {
      const world = twoTxWorld();
      const p = preview(world);
      let first;
      if (step === 'LOG') {
        first = withFault({REIMPORT_AFTER_MARKER: true}, () => runReimport(world, p.token));
        assert.equal(first.ok, false, step);
        assert.equal(first.code, 'INTERRUPTED', step);
      } else {
        const realClock = gas.context.partnerBatchClockNow_;
        const realWrite = gas.context.writeReimportMarker_;
        let now = 1000000;
        let advanced = false;
        try {
          gas.context.partnerBatchClockNow_ = () => now;
          gas.context.writeReimportMarker_ = function(marker) {
            const result = realWrite.call(this, marker);
            if (!advanced && marker && marker.step === step) {
              advanced = true;
              now += 241000;
            }
            return result;
          };
          const context = makeContext(world, {startedAt: now});
          first = gas.call('reimportRun_', ['C001', 'file1', context,
            {token: p.token, notImportedToFreee: false}]);
        } finally {
          gas.context.partnerBatchClockNow_ = realClock;
          gas.context.writeReimportMarker_ = realWrite;
        }
        assert.equal(advanced, true, step);
        assert.equal(first.ok, false, step);
        assert.equal(first.code, 'INTERRUPTED', step);
        assert.equal(first.detailCode, 'TIME_BUDGET', step);
        assert.equal(first.step, step, step);
      }
      const marker = parseMarker('file1');
      assert.equal(marker.step, step, step + ' marker step');
      assert.equal(marker.runningSince, null, step + ' runningSince');
      assert.equal(marker.lastCode, step === 'LOG' ? 'FAULT_INJECTED' : 'TIME_BUDGET', step);
      const fileStateBefore = call('getFileState', ['file1']);
      const driveNameBefore = gas.stubs.getFile('file1').getName();
      if (step === 'STATE') {
        assert.equal(fileStateBefore, 'REVIEW_WAIT', 'STATE first stop must keep state');
        assert.equal(driveNameBefore, PREFIXED_NAME, 'STATE first stop must keep name');
      }
      if (step === 'HASH') {
        assert.equal(cell(masterSheet('クレカ処理ログ'), 2, 13), 'submitted-hash-old');
        assert.equal(cell(masterSheet('恒久ファイルインデックス'), 2, 6), 'submitted-hash-old');
      }

      setProperty('DESTINATION_COMPACTION_PENDING', JSON.stringify({customerId: 'C001'}));
      try {
        const before = captureTables({destIds: [world.destId]});
        gas.stubs.resetApiCallCounts();
        const p2 = preview(world);
        assert.equal(p2.ok, true, step + ' preview');
        assert.equal(p2.resume, true, step + ' preview');
        assert.equal(p2.step, step, step + ' preview step');
        const second = runReimport(world, p2.token);
        assert.equal(second.ok, false, step);
        assert.equal(second.code, 'INTERRUPTED', step);
        assert.equal(second.detailCode, 'DESTINATION_COMPACTION_PENDING', step);
        assert.equal(second.step, step, step);
        assert.deepEqual(captureTables({destIds: [world.destId]}), before,
          step + ' must not write business tables');
        assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0, step + ' batchUpdate');
        const stored = parseMarker('file1');
        assert.equal(stored.step, step, step + ' stored step');
        assert.equal(stored.runningSince, null, step + ' stored runningSince');
        assert.equal(stored.lastCode, 'DESTINATION_COMPACTION_PENDING', step);
        assert.equal(gas.stubs.getFile('file1').getName(), driveNameBefore,
          step + ' drive name must not change');
        if (step === 'STATE') {
          assert.equal(call('getFileState', ['file1']), fileStateBefore,
            step + ' file state must not change');
        }
        if (step === 'HASH') {
          assert.equal(cell(masterSheet('クレカ処理ログ'), 2, 13), 'submitted-hash-old');
          assert.equal(cell(masterSheet('恒久ファイルインデックス'), 2, 6), 'submitted-hash-old');
        }
      } finally {
        clearProperty('DESTINATION_COMPACTION_PENDING');
      }
      const p3 = preview(world);
      assert.equal(p3.ok, true, step + ' final preview');
      assert.equal(p3.resume, true, step + ' final preview');
      const third = runReimport(world, p3.token);
      assertTwoTxReimported(world, third, {resumed: true});
    }
  });

  // ================= T24 =================
  test('reimport T24: an open FORMAT_UNKNOWN review blocks both preview and run without writes', () => {
    const world = oneTxWorld();
    addReview({reviewId: 'RV_T24_FORMAT', status: 'OPEN', reviewType: 'FORMAT_UNKNOWN',
      fileId: 'file1', customerId: 'C001'});
    expectPreviewBlocker(world, 'FORMAT_UNKNOWN');
    assert.equal(call('getReviewById', ['RV_T24_FORMAT']).status, 'OPEN');
  });

  // ================= T25 =================
  test('reimport T25: Drive rename failure still succeeds and reports PENDING_RETRY or FAILED_MAX_RETRY', () => {
    let world = oneTxWorld({renameAllowed: false});
    const p = preview(world);
    const result = runReimport(world, p.token);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.renameState, 'PENDING_RETRY');
    assert.equal(call('getFileState', ['file1']), 'DISCOVERED');
    assert.equal(cell(masterSheet('クレカ処理ログ'), 2, 17), 'DISCOVERED');
    assert.equal(cell(masterSheet('クレカ処理ログ'), 2, 32), 'PENDING_RETRY');
    assert.equal(cell(masterSheet('クレカ処理ログ'), 2, 33), 2);
    assert.equal(gas.stubs.getFile('file1').getName(), PREFIXED_NAME);

    const realMax = evaluate('SETTINGS.MAX_RENAME_RETRIES');
    try {
      world = oneTxWorld({renameAllowed: false});
      gas.evaluate('SETTINGS.MAX_RENAME_RETRIES = 2;');
      const p2 = preview(world);
      const result2 = runReimport(world, p2.token);
      assert.equal(result2.ok, true, JSON.stringify(result2));
      assert.equal(result2.renameState, 'FAILED_MAX_RETRY');
      assert.equal(cell(masterSheet('クレカ処理ログ'), 2, 17), 'DISCOVERED');
      assert.equal(cell(masterSheet('クレカ処理ログ'), 2, 32), 'FAILED_MAX_RETRY');
    } finally {
      gas.evaluate('SETTINGS.MAX_RENAME_RETRIES = ' + JSON.stringify(realMax) + ';');
    }
  });

  // ================= T26 =================
  test('reimport T26: another file in the same destination and the dictionaries are untouched', () => {
    const world = twoTxWorld();
    const other = addOtherFile(world, 'file2', 'TX_OTHER_26', 4);
    const otherReview = addReview({reviewId: 'RV_OTHER_26', status: 'OPEN',
      reviewType: 'PARTNER', fullTxId: 'TX_OTHER_26', fileId: 'file2', customerId: 'C001',
      detail: '{"other":true}'});
    // 辞書の表に行を入れる。
    const commonDict = masterSheet('共通取引先辞書');
    const localDict = masterSheet('顧客別取引先辞書');
    const dictRow1 = blank(18); dictRow1[0] = 'DICT_T26_1'; dictRow1[1] = '架空店'; dictRow1[2] = '架空店';
    dictRow1[3] = '株式会社架空'; dictRow1[4] = 'exact_original'; dictRow1[9] = true;
    const dictRow2 = blank(18); dictRow2[0] = 'DICT_T26_2'; dictRow2[1] = '架空別店';
    dictRow2[2] = '架空別店'; dictRow2[3] = '株式会社架空別'; dictRow2[9] = true;
    commonDict.getRange(2, 1, 1, 18).setValues([dictRow1]);
    localDict.getRange(2, 1, 1, 18).setValues([dictRow2]);

    const otherDestBefore = plain(destSheet('dest1').getRange(4, 1, 1, 10).getValues());
    const otherTxBefore = plain(masterSheet('クレカ取引ログ')
      .getRange(other.txRowNumber, 1, 1, 49).getValues());
    const otherReviewBefore = plain(masterSheet('要確認')
      .getRange(otherReview.rowNumber, 1, 1, 32).getValues());
    const otherIndexBefore = plain(txidxSpreadsheet().getSheetByName('TXIDX_C001_2026')
      .getRange(other.indexRowNumber, 1, 1, 11).getValues());
    const commonBefore = sheetValues(commonDict);
    const localBefore = sheetValues(localDict);

    const p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    const result = runReimport(world, p.token);
    assert.equal(result.ok, true, JSON.stringify(result));

    assert.deepEqual(plain(destSheet('dest1').getRange(4, 1, 1, 10).getValues()), otherDestBefore);
    assert.deepEqual(plain(masterSheet('クレカ取引ログ')
      .getRange(other.txRowNumber, 1, 1, 49).getValues()), otherTxBefore);
    assert.deepEqual(plain(masterSheet('要確認')
      .getRange(otherReview.rowNumber, 1, 1, 32).getValues()), otherReviewBefore);
    assert.deepEqual(plain(txidxSpreadsheet().getSheetByName('TXIDX_C001_2026')
      .getRange(other.indexRowNumber, 1, 1, 11).getValues()), otherIndexBefore);
    assert.deepEqual(sheetValues(commonDict), commonBefore);
    assert.deepEqual(sheetValues(localDict), localBefore);
  });

  // ================= T28 =================
  test('reimport T28: direct component calls reject REVIEWER and a customer mismatch without writes', () => {
    const world = oneTxWorld();
    const baseContext = makeContext(world);
    const before = captureTables({destIds: [world.destId]});
    const invalidCalls = [
      ['reviewer-preview', 'AuthorizationError', () => gas.call('reimportPreview_',
        ['C001', 'file1', Object.assign({}, baseContext, {role: 'REVIEWER'})])],
      ['reviewer-run', 'AuthorizationError', () => gas.call('reimportRun_',
        ['C001', 'file1', Object.assign({}, baseContext, {role: 'REVIEWER'}),
          {token: 'x', notImportedToFreee: false}])],
      ['reviewer-plan', 'AuthorizationError', () => gas.call('reimportPlan_',
        ['C001', 'file1', Object.assign({}, baseContext, {role: 'REVIEWER'})])],
      ['customer-preview', 'TypeError', () => gas.call('reimportPreview_',
        ['C001', 'file1', Object.assign({}, baseContext, {customer: Object.assign({},
          baseContext.customer, {customerId: 'C999'})})])],
      ['customer-run', 'TypeError', () => gas.call('reimportRun_',
        ['C001', 'file1', Object.assign({}, baseContext, {customer: Object.assign({},
          baseContext.customer, {customerId: 'C999'})}),
          {token: 'x', notImportedToFreee: false}])],
      ['customer-plan', 'TypeError', () => gas.call('reimportPlan_',
        ['C001', 'file1', Object.assign({}, baseContext, {customer: Object.assign({},
          baseContext.customer, {customerId: 'C999'})})])]
    ];
    invalidCalls.forEach(([label, expectedName, fn]) => {
      gas.stubs.resetPropertyCallCounts();
      gas.stubs.resetApiCallCounts();
      const error = caught(fn);
      assert.equal(error.name, expectedName, label);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before, label);
      assert.equal(gas.stubs.getPropertyWrites().length, 0, label);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0, label);
      assert.deepEqual(call('activeLeases_', []), [], label);
    });
    // 空の文字列も TypeError。
    gas.stubs.resetPropertyCallCounts();
    let error = caught(() => call('reimportPreview_', ['', 'file1', baseContext]));
    assert.equal(error.name, 'TypeError');
    error = caught(() => call('reimportPreview_', ['C001', '', baseContext]));
    assert.equal(error.name, 'TypeError');
    // request の誤りも TypeError。
    error = caught(() => call('reimportRun_', ['C001', 'file1', baseContext,
      {token: '', notImportedToFreee: false}]));
    assert.equal(error.name, 'TypeError');
    error = caught(() => call('reimportRun_', ['C001', 'file1', baseContext,
      {token: 'x', notImportedToFreee: 'yes'}]));
    assert.equal(error.name, 'TypeError');
    assert.deepEqual(captureTables({destIds: [world.destId]}), before);
  });

  function secretWorld(options = {}) {
    const fileId = 'file_SECRET_27';
    const destId = 'dest_SECRET_27';
    const originalFileName = '【処理中】秘密明細.csv';
    const world = setupDirect({
      fileId: fileId, destId: destId, txRows: 10, destRows: 12,
      auditRows: 20, originalFileName: originalFileName, driveName: originalFileName
    });
    seedProcess(world, {state: options.state || 'REVIEW_WAIT',
      originalFileName: originalFileName, submittedContentHash: 'submitted-secret'});
    if (options.withTx !== false) {
      const txId = 'TX_SECRET_27_A';
      const planned = {b: '2025-12-10', f: '秘匿株式会社', i: '仕入れ',
        k: '秘境ストアZ', m: 987654, g: '課税10%', c: 'SECRET_C27'};
      addTx({id: txId, fileId: fileId, status: 'COMMITTED', destId: destId,
        destSheet: '入力用シート', destRow: 2, sourceRow: 2,
        merchant: '秘境ストアZ', amount: 987654, planned: planned, verified: planned,
        registeredAt: '2026-01-01T00:00:00+09:00'});
      setDestRow(2, {txId: txId, b: planned.b, f: planned.f, i: planned.i,
        k: planned.k, m: planned.m, g: planned.g, l: '', c: planned.c}, destId);
      addIndexRow(txId, 'C001', fileId, 2026, {freeeStatus: 'NOT_IMPORTED'});
      world.secretTxId = txId;
    }
    world.fileId = fileId;
    world.destId = destId;
    return world;
  }

  const REIMPORT_LOG_KEYS = ['opId', 'code', 'detailCode', 'step', 'state', 'resumed',
    'canceled', 'rowsCleared', 'alreadyEmpty', 'noRow', 'reviewsClosed', 'ms', 'reads'];
  const SENSITIVE_27 = ['秘境ストアZ', '秘匿株式会社', '987654', '秘密明細.csv',
    'file_SECRET_27', 'TX_SECRET_27_A', 'dest_SECRET_27'];

  function inspectReimportLog(action) {
    gas.stubs.clearLogs();
    let result = null;
    let error = null;
    try {
      result = action();
    } catch (caughtError) {
      error = caughtError;
    }
    const lines = gas.stubs.getLogLines().filter((line) => line.indexOf('REIMPORT ') === 0);
    assert.equal(lines.length, 1, 'exactly one REIMPORT line per run: ' +
      JSON.stringify(gas.stubs.getLogLines()));
    const line = lines[0];
    const parsed = JSON.parse(line.slice('REIMPORT '.length));
    assert.deepEqual(Object.keys(parsed).sort(), REIMPORT_LOG_KEYS.slice().sort());
    Object.keys(parsed).forEach((key) => {
      const value = parsed[key];
      assert.ok(value === null || typeof value === 'string' ||
        typeof value === 'number' || typeof value === 'boolean' ||
        typeof value === 'undefined', key);
    });
    SENSITIVE_27.forEach((text) => {
      assert.equal(line.indexOf(text) < 0, true, 'log must not include ' + text);
    });
    return {parsed: parsed, result: result, error: error, line: line};
  }

  // ================= T27 =================
  test('reimport T27: one REIMPORT log line per run with the exact 13 keys and no sensitive values', () => {
    // 成功（新しく始める）
    {
      const world = secretWorld();
      gas.stubs.clearLogs();
      const p = preview(world);
      assert.equal(gas.stubs.getLogLines().filter((line) =>
        line.indexOf('REIMPORT ') === 0).length, 0);
      const observed = inspectReimportLog(() => runReimport(world, p.token));
      assert.equal(observed.parsed.code, 'OK');
      assert.equal(observed.parsed.resumed, false);
      assert.equal(observed.parsed.step, 'STATE');
      assert.equal(observed.parsed.state, 'DISCOVERED');
      assert.equal(observed.parsed.canceled, 1);
      assert.equal(observed.parsed.rowsCleared, 1);
      assert.equal(observed.parsed.reviewsClosed, 0);
      assert.ok(observed.parsed.opId && observed.parsed.opId.indexOf('RI_') === 0);
    }
    // 例外（認可）
    {
      const world = secretWorld();
      const context = makeContext(world, {role: 'REVIEWER'});
      const observed = inspectReimportLog(() => runReimport(world, 'x', {context: context}));
      assert.ok(observed.error);
      assert.equal(observed.parsed.opId, null);
    }
    // 止める理由（FORMAT_UNKNOWN）
    {
      const world = secretWorld();
      addReview({reviewId: 'RV_SECRET_27_FORMAT', status: 'OPEN',
        reviewType: 'FORMAT_UNKNOWN', fileId: world.fileId, customerId: 'C001'});
      const p = preview(world);
      const observed = inspectReimportLog(() => runReimport(world, p.token));
      assert.equal(observed.parsed.code, 'FORMAT_UNKNOWN');
      assert.equal(observed.parsed.resumed, false);
    }
    // STATE_CHANGED
    {
      const world = secretWorld({state: 'DISCOVERED'});
      const observed = inspectReimportLog(() => runReimport(world, 'x'));
      assert.equal(observed.parsed.code, 'STATE_CHANGED');
    }
    // CHANGED_SINCE_PREVIEW
    {
      const world = secretWorld();
      preview(world);
      const observed = inspectReimportLog(() => runReimport(world, 'wrong-token'));
      assert.equal(observed.parsed.code, 'CHANGED_SINCE_PREVIEW');
    }
    // LEASE_CONFLICT
    {
      const world = secretWorld();
      appendLeaseRow({leaseId: 'LEASE_SECRET_27', customerId: 'C001',
        fileId: world.fileId, runId: 'RUN_OTHER', owner: 'owner@example.com',
        purpose: 'WRITE_ONLY'});
      const p = preview(world);
      const observed = inspectReimportLog(() => runReimport(world, p.token));
      assert.equal(observed.parsed.code, 'LEASE_CONFLICT');
    }
    // REIMPORT_PENDING_BROKEN
    {
      const world = secretWorld();
      setMarkerRaw(world.fileId, '{bad json');
      const observed = inspectReimportLog(() => runReimport(world, 'x'));
      assert.equal(observed.parsed.code, 'REIMPORT_PENDING_BROKEN');
    }
    // TIME_BUDGET
    {
      const world = secretWorld();
      const p = preview(world);
      const context = makeContext(world, {startedAt: evaluate('partnerBatchClockNow_()') - 181000});
      const observed = inspectReimportLog(() =>
        runReimport(world, p.token, {context: context}));
      assert.equal(observed.parsed.code, 'TIME_BUDGET');
    }
    // FREEE_CONFIRMATION_REQUIRED
    {
      const world = secretWorld({state: 'COMPLETED'});
      const p = preview(world);
      const observed = inspectReimportLog(() =>
        runReimport(world, p.token, {notImportedToFreee: false}));
      assert.equal(observed.parsed.code, 'FREEE_CONFIRMATION_REQUIRED');
    }
    // ALREADY_DONE
    {
      const world = secretWorld();
      masterSheet('クレカ処理ログ').getRange(2, 1).setValue('RUN_NEW');
      masterSheet('クレカ処理ログ').getRange(2, 13).setValue('new-hash');
      const marker = validMarker({opId: 'RI_secret_done', fileId: world.fileId,
        customerId: 'C001', dest: {id: world.destId, sheet: '入力用シート'},
        step: 'STATE', processRunId: 'RUN_1'});
      setMarkerRaw(world.fileId, marker);
      const observed = inspectReimportLog(() => runReimport(world, marker.opId));
      assert.equal(observed.parsed.code, 'ALREADY_DONE');
      assert.ok(observed.result.ok);
    }
    // INTERRUPTED → STILL_RUNNING → 続きの成功
    {
      const world = secretWorld();
      const p = preview(world);
      const interrupted = inspectReimportLog(() =>
        withFault({REIMPORT_AFTER_AUDIT: true}, () => runReimport(world, p.token)));
      assert.equal(interrupted.parsed.code, 'INTERRUPTED');
      assert.equal(interrupted.parsed.detailCode, 'FAULT_INJECTED');
      const marker = parseMarker(world.fileId);
      marker.runningSince = new Date().toISOString();
      setMarkerRaw(world.fileId, marker);
      const still = inspectReimportLog(() => runReimport(world, marker.opId));
      assert.equal(still.parsed.code, 'STILL_RUNNING');
      const marker2 = parseMarker(world.fileId);
      marker2.runningSince = null;
      setMarkerRaw(world.fileId, marker2);
      const resumed = inspectReimportLog(() => runReimport(world, marker.opId));
      assert.equal(resumed.parsed.code, 'OK');
      assert.equal(resumed.parsed.resumed, true);
      assert.ok(resumed.result.ok);
    }
  });

  // ================= T29 =================
  test('reimport T29: after a LOG-stage stop and an externally removed lease, closed reviews refuse writes and rows with IDs are not reserved', () => {
    const world = twoTxWorld();
    const p = preview(world);
    const first = withFault({REIMPORT_AFTER_AUDIT: true}, () => runReimport(world, p.token));
    assert.equal(first.ok, false);
    assert.equal(first.code, 'INTERRUPTED');
    const marker = parseMarker('file1');
    assert.equal(marker.runningSince, null);
    assert.equal(call('activeLeases_', []).filter((lease) =>
      String(lease.fileId) === 'file1').length, 1);
    const destBeforeReviewCalls = sheetValues(destSheet('dest1'));
    const txlogBefore = sheetValues(masterSheet('クレカ取引ログ'));

    // 開発者用の関数でリースが外された形: ハーネスでリースの行を消す。
    deleteLeaseRows('file1');
    assert.deepEqual(call('activeLeases_', []), []);

    const customer = call('getCustomerById', ['C001']);
    const beforeCalls = captureTables({destIds: [world.destId]});
    const partnerResult = call('resolvePartnerReviewsBatch', ['C001', 'file1',
      [{reviewId: world.review.reviewId, operation: 'ADOPT_EXISTING_PARTNER',
        partnerName: DICT_PARTNER, learn: false}],
      {actor: 'owner@example.com', customer: customer}]);
    assert.ok(partnerResult.errors.length >= 1);
    assert.equal(partnerResult.errors[0].code, 'ALREADY_SETTLED');
    const excludeResult = call('excludeOtherReviewsBatch', ['C001', 'file1',
      [{reviewId: world.review.reviewId, operation: 'EXCLUDE'}],
      {actor: 'owner@example.com', role: 'SYSTEM_ADMIN', customer: customer}]);
    assert.ok(excludeResult.errors.length >= 1);
    assert.equal(excludeResult.errors[0].code, 'ALREADY_SETTLED');
    assert.deepEqual(captureTables({destIds: [world.destId]}), beforeCalls,
      'closed reviews must not cause any write');
    assert.deepEqual(sheetValues(destSheet('dest1')), destBeforeReviewCalls);
    assert.deepEqual(sheetValues(masterSheet('クレカ取引ログ')), txlogBefore);

    // 別のファイルの取込（予約）を走らせても、ID の残る行は予約されない。
    const lease2 = call('acquireLease', ['C001', 'file2', 'RUN_FILE2_29',
      'owner@example.com', 'WRITE_ONLY']);
    const reserved = call('reserveDestinationRows', [customer, ['TX_NEW_OTHER_29'],
      'file2', lease2]);
    assert.equal(reserved.reserved.length, 1);
    assert.ok(reserved.reserved[0].rowNumber !== 2 && reserved.reserved[0].rowNumber !== 3,
      'rows holding transaction IDs must not be reserved');
    assert.equal(cell(destSheet('dest1'), 2, 7), TXA);
    assert.equal(cell(destSheet('dest1'), 3, 7), TXB);
    call('releaseLeaseById', [lease2, 'TEST_DONE']);

    const p2 = preview(world);
    assert.equal(p2.ok, true);
    assert.equal(p2.resume, true);
    const second = runReimport(world, p2.token);
    assertTwoTxReimported(world, second, {resumed: true});
    assert.equal(cell(destSheet('dest1'), 4, 7), 'TX_NEW_OTHER_29');
    assertAuditShape(marker.opId, [TXA, TXB]);
  });

  // ================= T30 =================
  test('reimport T30: a human reorder during ROWS reports DESTINATION_ROW_MOVED and the resume clears only the remaining own row', () => {
    const world = setupDirect({txRows: 10, destRows: 12, auditRows: 20});
    seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
      submittedContentHash: 'submitted-hash-old'});
    setDestRow(2, {txId: TXA, b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアA', m: 1000, g: '課税10%', l: '', c: 'A001'});
    setDestRow(3, {txId: 'TX_OTHER_30', b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアB', m: 2000, g: '課税10%', l: '', c: 'A002'});
    world.txRow = addTx({id: TXA, status: 'COMMITTED', destRow: 2, sourceRow: 2});
    addTx({id: 'TX_OTHER_30', fileId: 'file2', status: 'COMMITTED', destRow: 3, sourceRow: 3});
    addIndexRow(TXA, 'C001', 'file1', 2026, {freeeStatus: 'NOT_IMPORTED'});
    addIndexRow('TX_OTHER_30', 'C001', 'file2', 2026, {freeeStatus: 'NOT_IMPORTED'});

    const p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    let swapped = false;
    try {
      gas.stubs.onValuesBatchUpdate((request, spreadsheetId) => {
        if (swapped) return;
        if (String(spreadsheetId) !== world.destId) return;
        if (!request || !Array.isArray(request.data)) return;
        const clearDest = request.data.some((item) =>
          String(item.range).indexOf("'入力用シート'!") === 0 &&
          item.values && item.values[0] && item.values[0][0] === '');
        if (!clearDest) return;
        swapped = true;
        swapDestinationRows(2, 3);
      });
      const first = runReimport(world, p.token);
      assert.equal(swapped, true);
      assert.equal(first.ok, false);
      assert.equal(first.code, 'INTERRUPTED');
      assert.equal(first.detailCode, 'DESTINATION_ROW_MOVED');
      assert.deepEqual(first.rows, [2]);
    } finally {
      gas.stubs.onValuesBatchUpdate(null);
    }
    const marker = parseMarker('file1');
    assert.equal(marker.step, 'ROWS');
    assert.equal(cell(destSheet('dest1'), 3, 7), TXA,
      'our transaction ID moved to the other row');
    assert.equal(cell(destSheet('dest1'), 2, 7), '');

    const p2 = preview(world);
    assert.equal(p2.ok, true);
    assert.equal(p2.resume, true);
    const second = runReimport(world, p2.token);
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.resumed, true);
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 2, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.deepEqual(reachableRowValues(destSheet('dest1'), 3, [2, 3, 4, 5, 6, 7, 8, 9, 10]),
      blank(9));
    assert.equal(cell(masterSheet('クレカ取引ログ'), world.txRow, 10), 'CANCELED');
    assert.equal(cell(masterSheet('クレカ取引ログ'), world.txRow, 42), false);
    assert.equal(call('getFileState', ['file1']), 'DISCOVERED');
    assert.equal(readMarkerRaw('file1'), null);
    assert.deepEqual(call('activeLeases_', []), []);
    assert.equal(call('verifyChain', ['FULL']).ok, true);
  });

  // ================= T30b (L2) =================
  test('reimport T30b: losing another transaction ID during clear is DESTINATION_ROW_MOVED on its own', () => {
    const world = setupDirect({txRows: 10, destRows: 12, auditRows: 20});
    seedProcess(world, {state: 'REVIEW_WAIT', originalFileName: PREFIXED_NAME,
      submittedContentHash: 'submitted-hash-old'});
    setDestRow(2, {txId: TXA, b: '2025-12-10', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアA', m: 1000, g: '課税10%', l: '', c: 'A001'});
    setDestRow(3, {txId: 'TX_OTHER_30B', b: '2025-12-11', f: DICT_PARTNER, i: '仕入れ',
      k: '架空ストアB', m: 2000, g: '課税10%', l: '', c: 'A002'});
    addTx({id: TXA, status: 'COMMITTED', destRow: 2, sourceRow: 2});
    addTx({id: 'TX_OTHER_30B', fileId: 'file2', status: 'COMMITTED', destRow: 3, sourceRow: 3});
    addIndexRow(TXA, 'C001', 'file1', 2026, {freeeStatus: 'NOT_IMPORTED'});
    addIndexRow('TX_OTHER_30B', 'C001', 'file2', 2026, {freeeStatus: 'NOT_IMPORTED'});

    const p = preview(world);
    assert.equal(p.ok, true, JSON.stringify(p.blockers));
    let moved = false;
    try {
      gas.stubs.onValuesBatchUpdate((request, spreadsheetId) => {
        if (moved) return;
        if (String(spreadsheetId) !== world.destId) return;
        if (!request || !Array.isArray(request.data)) return;
        const clearDest = request.data.some((item) =>
          String(item.range).indexOf("'入力用シート'!") === 0 &&
          item.values && item.values[0] && item.values[0][0] === '');
        if (!clearDest) return;
        moved = true;
        const sheet = destSheet('dest1');
        const otherRow = plain(sheet.getRange(3, 1, 1, 10).getValues());
        sheet.getRange(2, 1, 1, 10).setValues(otherRow);
        sheet.getRange(3, 1, 1, 10).setValues([blank(10)]);
      });
      const first = runReimport(world, p.token);
      assert.equal(moved, true);
      assert.equal(first.ok, false);
      assert.equal(first.code, 'INTERRUPTED');
      assert.equal(first.detailCode, 'DESTINATION_ROW_MOVED');
      assert.deepEqual(first.rows, [2]);
    } finally {
      gas.stubs.onValuesBatchUpdate(null);
    }
    const marker = parseMarker('file1');
    assert.equal(marker.step, 'ROWS');
    assert.equal(cell(destSheet('dest1'), 2, 7), '');
    assert.equal(cell(destSheet('dest1'), 3, 7), '');
  });

  // ================= T31 =================
  test('reimport T31: the 181s start budget stops before the marker, and 241s after LOG interrupts with TIME_BUDGET', () => {
    // 入口の startedAt を 181 秒前にして実行 → 印を書く前に TIME_BUDGET
    {
      const world = twoTxWorld();
      const p = preview(world);
      const context = makeContext(world, {
        startedAt: evaluate('partnerBatchClockNow_()') - 181000
      });
      gas.stubs.resetPropertyCallCounts();
      gas.stubs.resetApiCallCounts();
      const before = captureTables({destIds: [world.destId]});
      const result = gas.call('reimportRun_', ['C001', 'file1', context,
        {token: p.token, notImportedToFreee: false}]);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'TIME_BUDGET');
      assert.equal(readMarkerRaw('file1'), null);
      assert.deepEqual(call('activeLeases_', []), []);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
    }
    // LOG の後で経過が 241 秒になるよう時計を進める → INTERRUPTED（TIME_BUDGET）
    {
      const world = twoTxWorld();
      const p = preview(world);
      const realClock = gas.context.partnerBatchClockNow_;
      const realWrite = gas.context.writeReimportMarker_;
      let now = 1000000;
      let advanced = false;
      let first;
      try {
        gas.context.partnerBatchClockNow_ = () => now;
        gas.context.writeReimportMarker_ = function(marker) {
          const result = realWrite.call(this, marker);
          if (!advanced && marker && marker.step === 'ROWS') {
            advanced = true;
            now += 241000;
          }
          return result;
        };
        const context = makeContext(world, {startedAt: now});
        first = gas.call('reimportRun_', ['C001', 'file1', context,
          {token: p.token, notImportedToFreee: false}]);
      } finally {
        gas.context.partnerBatchClockNow_ = realClock;
        gas.context.writeReimportMarker_ = realWrite;
      }
      assert.equal(advanced, true);
      assert.equal(first.ok, false);
      assert.equal(first.code, 'INTERRUPTED');
      assert.equal(first.detailCode, 'TIME_BUDGET');
      assert.equal(first.step, 'ROWS');
      const marker = parseMarker('file1');
      assert.equal(marker.step, 'ROWS');
      assert.equal(marker.runningSince, null);
      assert.equal(marker.lastCode, 'TIME_BUDGET');
      assert.equal(call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1').length, 1);

      const p2 = preview(world);
      assert.equal(p2.ok, true);
      assert.equal(p2.resume, true);
      assert.equal(p2.step, 'ROWS');
      const second = runReimport(world, p2.token);
      assertTwoTxReimported(world, second, {resumed: true});
    }
  });

  // ================= T31b (L3) =================
  test('reimport T31b: a lock wait can exhaust the start budget at F7, the time budget at ROWS, and at the resume LOG phase', () => {
    // F7 のロックを取る直前に 181 秒へ進める → TIME_BUDGET、印なし、リースは外れる。
    {
      const world = twoTxWorld();
      const p = preview(world);
      const before = captureTables({destIds: [world.destId]});
      const realClock = gas.context.partnerBatchClockNow_;
      const realWith = gas.context.withScriptLock_;
      const realAcquire = gas.context.acquireLease;
      let now = 1000000;
      let armed = false;
      let result;
      try {
        gas.context.partnerBatchClockNow_ = () => now;
        gas.context.acquireLease = function() {
          const leaseId = realAcquire.apply(this, arguments);
          armed = true;
          return leaseId;
        };
        gas.context.withScriptLock_ = function(callback) {
          if (armed) {
            armed = false;
            now += 181000;
          }
          return realWith.apply(this, arguments);
        };
        gas.stubs.resetPropertyCallCounts();
        gas.stubs.resetApiCallCounts();
        const context = makeContext(world, {startedAt: now});
        result = plain(gas.call('reimportRun_', ['C001', 'file1', context,
          {token: p.token, notImportedToFreee: false}]));
      } finally {
        gas.context.partnerBatchClockNow_ = realClock;
        gas.context.withScriptLock_ = realWith;
        gas.context.acquireLease = realAcquire;
      }
      assert.deepEqual(result, {ok: false, code: 'TIME_BUDGET'});
      assert.equal(readMarkerRaw('file1'), null);
      assert.deepEqual(call('activeLeases_', []).filter((lease) =>
        String(lease.fileId) === 'file1'), []);
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
      const releases = auditRows().filter((row) => String(row[2]) === 'LEASE_RELEASE');
      assert.equal(releases.length, 1);
      assert.equal(releases[0][11], 'REIMPORT_DONE');
    }

    // ROWS のロックを取る直前に 241 秒へ進める → INTERRUPTED/TIME_BUDGET、転記先は書かない。
    {
      const world = twoTxWorld();
      const p = preview(world);
      const realClock = gas.context.partnerBatchClockNow_;
      const realWith = gas.context.withScriptLock_;
      const realRows = gas.context.reimportRows_;
      let now = 1000000;
      let armed = false;
      let destBatchUpdates = 0;
      let first;
      try {
        gas.stubs.onValuesBatchUpdate((request, spreadsheetId) => {
          if (String(spreadsheetId) === world.destId) destBatchUpdates += 1;
        });
        gas.context.partnerBatchClockNow_ = () => now;
        gas.context.reimportRows_ = function() {
          armed = true;
          return realRows.apply(this, arguments);
        };
        gas.context.withScriptLock_ = function(callback) {
          if (armed) {
            armed = false;
            now += 241000;
          }
          return realWith.apply(this, arguments);
        };
        const context = makeContext(world, {startedAt: now});
        first = gas.call('reimportRun_', ['C001', 'file1', context,
          {token: p.token, notImportedToFreee: false}]);
      } finally {
        gas.stubs.onValuesBatchUpdate(null);
        gas.context.partnerBatchClockNow_ = realClock;
        gas.context.withScriptLock_ = realWith;
        gas.context.reimportRows_ = realRows;
      }
      assert.equal(first.ok, false);
      assert.equal(first.code, 'INTERRUPTED');
      assert.equal(first.detailCode, 'TIME_BUDGET');
      assert.equal(first.step, 'ROWS');
      assert.equal(destBatchUpdates, 0);
      const marker = parseMarker('file1');
      assert.equal(marker.step, 'ROWS');
      assert.equal(marker.runningSince, null);
      assert.equal(marker.lastCode, 'TIME_BUDGET');
      const p2 = preview(world);
      assert.equal(p2.ok, true);
      assert.equal(p2.resume, true);
      assert.equal(p2.step, 'ROWS');
      const second = runReimport(world, p2.token);
      assertTwoTxReimported(world, second, {resumed: true});
    }

    // 続きの LOG のロックを取る直前に 241 秒へ進める → INTERRUPTED/TIME_BUDGET、LOG は書かない。
    {
      const world = twoTxWorld();
      const p = preview(world);
      const firstStop = withFault({REIMPORT_AFTER_MARKER: true}, () => runReimport(world, p.token));
      assert.equal(firstStop.ok, false);
      assert.equal(firstStop.code, 'INTERRUPTED');
      const storedBefore = parseMarker('file1');
      assert.equal(storedBefore.step, 'LOG');
      const before = captureTables({destIds: [world.destId]});
      const p2 = preview(world);
      assert.equal(p2.ok, true);
      assert.equal(p2.resume, true);
      assert.equal(p2.step, 'LOG');
      const realClock = gas.context.partnerBatchClockNow_;
      const realWith = gas.context.withScriptLock_;
      const realFileName = gas.context.reimportFileName_;
      let now = 1000000;
      let armed = false;
      let second;
      try {
        gas.context.partnerBatchClockNow_ = () => now;
        gas.context.reimportFileName_ = function() {
          const result = realFileName.apply(this, arguments);
          armed = true;
          return result;
        };
        gas.context.withScriptLock_ = function(callback) {
          if (armed) {
            armed = false;
            now += 241000;
          }
          return realWith.apply(this, arguments);
        };
        gas.stubs.resetPropertyCallCounts();
        gas.stubs.resetApiCallCounts();
        const context = makeContext(world, {startedAt: now});
        second = gas.call('reimportRun_', ['C001', 'file1', context,
          {token: p2.token, notImportedToFreee: false}]);
      } finally {
        gas.context.partnerBatchClockNow_ = realClock;
        gas.context.withScriptLock_ = realWith;
        gas.context.reimportFileName_ = realFileName;
      }
      assert.equal(second.ok, false);
      assert.equal(second.code, 'INTERRUPTED');
      assert.equal(second.detailCode, 'TIME_BUDGET');
      assert.equal(second.step, 'LOG');
      const marker = parseMarker('file1');
      assert.equal(marker.step, 'LOG');
      assert.equal(marker.runningSince, null);
      assert.equal(marker.lastCode, 'TIME_BUDGET');
      assert.deepEqual(captureTables({destIds: [world.destId]}), before);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
    }
  });

  // ================= T4 (real import pipeline) =================
  function matrix(rows, columns) {
    return Array.from({length: rows}, () => blank(columns));
  }

  function partnerFormatRow() {
    const row = blank(34);
    Object.assign(row, {
      0: 'smbc_family', 1: '三井住友系', 2: 'active', 3: 'TRUE', 4: '["csv"]',
      5: JSON.stringify({allOf: [{maxRow: 1,
        keywords: ['利用日', '利用店名', '金額', '使用用途'], minMatch: 4}]}),
      6: 1, 7: 2, 8: 'A', 9: 'B', 10: 'C', 11: 'D', 12: '',
      14: JSON.stringify({excludeRowRanges: [{from: 1, to: 1}],
        excludeWhenDateAndAmountEmpty: true, rules: []}),
      16: JSON.stringify({sources: [{id: 'fn', kind: 'fileName',
        pattern: '(20\\d{2})(0[1-9]|1[0-2])', groups: {year: 1, month: 2},
        yearDigits: 4, means: 'payment', offsetMonths: 1}]}),
      17: 'generic', 18: 1, 19: 'owner@example.com',
      21: '2026-01-01T00:00:00+09:00', 29: 'NEW', 33: '2026-01-01T00:00:00+09:00'
    });
    return row;
  }

  function knownMerchantRow(original = '既知店', partner = '株式会社既知店') {
    const row = blank(18);
    Object.assign(row, {
      0: 'DICT_' + original, 1: original, 2: original, 3: partner,
      4: 'exact_original', 5: 1, 9: 'TRUE', 10: 'owner@example.com',
      12: '2026-01-01T00:00:00+09:00', 13: 1, 14: 'TRUE', 15: 'FALSE'
    });
    return row;
  }

  function pipelineTemplate(id, options = {}) {
    const headerRow = Number(options.headerRow || 4);
    const dataStartRow = Number(options.dataStartRow || headerRow + 1);
    const maxRows = Number(options.maxRows || 40);
    const maxColumns = 10;
    const values = matrix(maxRows, maxColumns);
    const formulas = matrix(maxRows, maxColumns);
    values[headerRow - 1] = [
      '', '利用日', 'freee取引先名', '摘要', '金額', 'メモ', '内部ID', '税区分',
      '勘定科目', '消費税'
    ];
    for (let row = dataStartRow; row <= maxRows; row += 1) {
      values[row - 1][7] = '課税10%';
      values[row - 1][8] = '会議費';
      formulas[row - 1][9] = `=N${row - 1}+L${row}-M${row}`;
    }
    gas.stubs.createSpreadsheet(id, {name: options.name || id, sheets: [
      {name: options.destinationSheetName || '入力用シート', values, formulas,
        maxRows, maxColumns},
      {name: '取込用', values: [['出力']], formulas: [[''], ['=入力用シート!B1']],
        maxRows: 20, maxColumns: 10},
      {name: '取引先一覧', values: [['元店名', '取引先名'], ['既知店', '株式会社既知店']]}
    ]});
  }

  function pipelineWorld() {
    gas.stubs.reset();
    gas.stubs.createSpreadsheet('master', {sheets: [{name: '仮', values: [['x']]}]});
    gas.stubs.setActiveSpreadsheet('master');
    gas.call('setMasterSpreadsheetId', ['master']);
    gas.call('provisionMasterSheets', []);
    gas.stubs.setSpreadsheetOwner('master', 'owner@example.com');
    gas.stubs.setActiveUser('owner@example.com');
    gas.evaluate("SETTINGS.EXECUTION_TIMEOUT_SECONDS=300;" +
      "SETTINGS.SAFETY_MARGIN_SECONDS=60;" +
      "SETTINGS.TX_INDEX_SPREADSHEET_ID='txidx';" +
      "SETTINGS.SNAPSHOT_SPREADSHEET_ID='snap';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='corpus';" +
      "SETTINGS.PARALLEL_WORK_FOLDER_ID='';" +
      'SETTINGS.FAULT_INJECTION=null;' +
      'resetFaultInjectionCache_(); resetApiReadWindow_();' +
      'forgetFileRowNumbers_(); forgetAppendedTxRows_(); forgetRunScopedReads_();');
    gas.stubs.createSpreadsheet('txidx', {sheets: []});
    gas.stubs.createSpreadsheet('snap', {sheets: []});
    gas.stubs.createFolder('corpus', {fileIds: []});
    gas.stubs.getSpreadsheet('master').getSheetByName('カード形式マスター')
      .appendRow(partnerFormatRow());
    gas.stubs.createFolder('card1', {name: 'カード1', fileIds: [], subFolderIds: []});
    gas.stubs.createFolder('root1', {name: '顧客1ルート', fileIds: [], subFolderIds: ['card1']});
    gas.stubs.createFolder('destParent1', {name: '転記先1', fileIds: ['dest1'], subFolderIds: []});
    pipelineTemplate('dest1', {name: '顧客1_雛形', headerRow: 4, dataStartRow: 5, maxRows: 40});
    gas.call('registerTestCustomer', [{
      customerId: 'C001', customerName: '架空顧客一', active: true,
      sourceFolderId: 'root1', destinationSpreadsheetId: 'dest1',
      destinationSheetName: '入力用シート', partnerListSheetName: '取引先一覧',
      columns: {B: 2, F: 3, I: 4, K: 5, M: 6, txId: 7, G: 8},
      headerRow: 4, dataStartRow: 5, rowScanLastColumn: 10,
      rowScanExcludedColumns: [8, 9, 10],
      reviewers: 'reviewer@example.com', admins: 'owner@example.com',
      customerCategory: 'CORPORATE'
    }]);
    gas.stubs.getSpreadsheet('master').getSheetByName('共通取引先辞書')
      .appendRow(knownMerchantRow());
    gas.stubs.setActiveUser('reviewer@example.com');
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    return {customerId: 'C001', cardId: 'card1', destId: 'dest1'};
  }

  function putPipelineCsv(world, options = {}) {
    const fileId = options.fileId || 'file_t4_1';
    const rows = options.rows || ['2025/12/10,既知店,1000,仕入れ'];
    const content = ['利用日,利用店名,金額,使用用途'].concat(rows).join('\n') + '\n';
    gas.stubs.createFile(fileId, {
      name: `三井住友カード202601_${fileId}.csv`,
      bytes: Buffer.from(content, 'utf8'), contentType: 'text/csv',
      lastUpdated: new Date(Date.now() - 60 * 60 * 1000),
      createdTime: '2026-08-01T00:00:00Z'
    });
    gas.stubs.getFolder(world.cardId).fileIds.push(fileId);
    return fileId;
  }

  function importAll(world, options) {
    return call('webAppRunImport', [world.customerId, world.cardId, options || {}]);
  }

  function activeDestinationRows(destId) {
    const customer = call('getCustomerById', ['C001']);
    const destCustomer = Object.assign({}, customer, {
      destinationSpreadsheetId: destId, destinationSheetName: '入力用シート'
    });
    const index = gas.call('buildIndex', [destCustomer]);
    const rows = [];
    index.byTxId.forEach((rowNumbers, key) => {
      rowNumbers.forEach((rowNumber) => {
        if (Number(rowNumber) >= 5) rows.push({txId: key, rowNumber: rowNumber});
      });
    });
    return rows.sort((a, b) => a.rowNumber - b.rowNumber);
  }

  test('reimport T4: after reimport the same file imports again without DUPLICATE_CONTENT/INV-07; another file is still duplicate', () => {
    const world = pipelineWorld();
    const fileId = putPipelineCsv(world, {fileId: 'file_t4_1'});
    const r1 = importAll(world);
    assert.equal(r1.done, 1, JSON.stringify(r1));
    assert.equal(r1.fileResults.length, 1, JSON.stringify(r1));
    assert.equal(r1.fileResults[0].outcome, 'WRITTEN', JSON.stringify(r1.fileResults[0]));
    const destId = r1.destinationSpreadsheetId;
    assert.ok(destId);
    const state1 = call('getFileState', [fileId]);
    assert.ok(['REVIEW_WAIT', 'COMPLETED'].indexOf(state1) >= 0, state1);
    const txs1 = call('getTransactionsForFile_', [fileId]);
    assert.equal(txs1.length, 1, JSON.stringify(txs1));
    const txId = txs1[0].fullTxId;
    const firstRow = Number(txs1[0].destinationRow);
    assert.ok(firstRow >= 5, 'first row=' + firstRow);
    const destRows1 = activeDestinationRows(destId);
    assert.deepEqual(destRows1.map((item) => item.txId), [txId]);

    // 取り込み直す。
    const context = {
      customer: call('getCustomerById', ['C001']),
      actor: 'owner@example.com', role: 'SYSTEM_ADMIN',
      startedAt: evaluate('partnerBatchClockNow_()')
    };
    const pv = call('reimportPreview_', ['C001', fileId, context]);
    assert.equal(pv.ok, true, JSON.stringify(pv));
    assert.deepEqual(pv.blockers, [], JSON.stringify(pv.blockers));
    const rr = call('reimportRun_', ['C001', fileId, context,
      {token: pv.token, notImportedToFreee: true}]);
    assert.equal(rr.ok, true, JSON.stringify(rr));
    assert.equal(rr.nextState, 'DISCOVERED');
    assert.equal(call('getFileState', [fileId]), 'DISCOVERED');
    assert.deepEqual(call('getTransactionsForFile_', [fileId]), []);
    assert.deepEqual(activeDestinationRows(destId), []);
    assert.equal(call('getProcessLogRecord_', [fileId]).values[12] || '', '');
    assert.equal(call('getPermanentFileIndexRecord_', [fileId]).values[5] || '', '');

    // 同じファイルをもう一度取り込む（同じ転記先へ）。
    const r2 = importAll(world, {destinationSpreadsheetId: destId});
    assert.equal(r2.done, 1, JSON.stringify(r2));
    assert.equal(r2.fileResults.length, 1, JSON.stringify(r2));
    const fileResult2 = r2.fileResults[0];
    assert.equal(fileResult2.code || null, null,
      'must not stop with DUPLICATE_CONTENT or INV-07: ' + JSON.stringify(fileResult2));
    assert.equal(fileResult2.outcome, 'WRITTEN', JSON.stringify(fileResult2));
    const txs2 = call('getTransactionsForFile_', [fileId]);
    assert.equal(txs2.length, 1, JSON.stringify(txs2));
    assert.equal(txs2[0].fullTxId, txId, 'the same transaction ID is registered again');
    assert.notEqual(txs2[0]._rowNumber, txs1[0]._rowNumber, 'a new generation row is appended');
    const destRows2 = activeDestinationRows(destId);
    assert.deepEqual(destRows2.map((item) => item.txId), [txId]);
    assert.ok(destRows2[0].rowNumber >= 5);
    assert.equal(Number(txs2[0].destinationRow), destRows2[0].rowNumber);
    assert.equal(destRows2[0].rowNumber, firstRow,
      'the freed top row is used first');
    const state2 = call('getFileState', [fileId]);
    assert.ok(['REVIEW_WAIT', 'COMPLETED'].indexOf(state2) >= 0, state2);

    // 同じ顧客の別ファイルに同じ内容は、今までどおり重複として扱われる。
    const fileB = putPipelineCsv(world, {fileId: 'file_t4_2'});
    const r3 = importAll(world, {destinationSpreadsheetId: destId});
    assert.equal(r3.fileResults.length, 1, JSON.stringify(r3));
    assert.equal(r3.fileResults[0].fileId, fileB);
    assert.equal(r3.fileResults[0].code, 'DUPLICATE_CONTENT',
      JSON.stringify(r3.fileResults[0]));
    assert.equal(r3.fileResults[0].outcome, 'NO_WRITE', JSON.stringify(r3.fileResults[0]));
    assert.equal(r3.fileResults[0].written, 0, JSON.stringify(r3.fileResults[0]));
    assert.deepEqual(call('getTransactionsForFile_', [fileB]), []);
  });

  // ================= T32 =================
  test('reimport T32: a lock timeout in C1 returns LEASE_CONFLICT without changing the marker; another C1 error propagates', () => {
    const threshold = evaluate('leaseForceReleaseMinSeconds_()');
    const oldRunningSince = new Date(Date.now() - (threshold + 60) * 1000).toISOString();
    function prepareResumeWorld() {
      const world = twoTxWorld();
      const p = preview(world);
      const first = withFault({REIMPORT_AFTER_AUDIT: true}, () => runReimport(world, p.token));
      assert.equal(first.ok, false);
      assert.equal(first.code, 'INTERRUPTED');
      const marker = parseMarker('file1');
      // 印の runningSince を古い時刻にする。C1 は通り、もし共通の出口を通れば
      // runningSince が null に書き換わるので、1 バイトも変わらないことを確かめられる。
      marker.runningSince = oldRunningSince;
      setMarkerRaw('file1', JSON.stringify(marker));
      return {world: world, marker: marker};
    }

    // C1 の withScriptLock_ がロックの時間切れ（LEASE_CONFLICT）を投げる。
    {
      const prepared = prepareResumeWorld();
      const rawBefore = String(readMarkerRaw('file1'));
      const tablesBefore = captureTables({destIds: [prepared.world.destId]});
      const leasesBefore = call('activeLeases_', []);
      gas.stubs.clearLogs();
      gas.stubs.resetPropertyCallCounts();
      gas.stubs.resetApiCallCounts();
      gas.stubs.getScriptLock().setTryLockResults([false]);
      const result = runReimport(prepared.world, prepared.marker.opId);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'LEASE_CONFLICT');
      assert.equal(result.waitMinutes, 1);
      assert.equal(result.staleLease, false);
      assert.equal(readMarkerRaw('file1'), rawBefore, 'marker must stay byte-for-byte identical');
      assert.deepEqual(captureTables({destIds: [prepared.world.destId]}), tablesBefore);
      assert.deepEqual(call('activeLeases_', []), leasesBefore);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
      assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
      const logged = gas.stubs.getLogs().filter((line) => line.startsWith('REIMPORT '));
      assert.equal(logged.length, 1);
      assert.equal(JSON.parse(logged[0].slice('REIMPORT '.length)).code, 'LEASE_CONFLICT');
    }

    // C1 の中で別の例外 → 例外がそのまま出て、印は変わらない。
    {
      const prepared = prepareResumeWorld();
      const rawBefore = String(readMarkerRaw('file1'));
      const tablesBefore = captureTables({destIds: [prepared.world.destId]});
      gas.stubs.resetPropertyCallCounts();
      gas.stubs.resetApiCallCounts();
      const error = withMocks({
        activeLeases_() {
          const boom = new Error('C1 exploded');
          boom.code = 'BOOM';
          throw boom;
        }
      }, () => caught(() => runReimport(prepared.world, prepared.marker.opId)));
      assert.equal(error.code, 'BOOM');
      assert.equal(error.message, 'C1 exploded');
      assert.equal(readMarkerRaw('file1'), rawBefore, 'marker must stay byte-for-byte identical');
      assert.deepEqual(captureTables({destIds: [prepared.world.destId]}), tablesBefore);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);
    }
  });

  // ================= T32b (L5) =================
  test('reimport T32b: a lock timeout at the F7 lock returns LEASE_CONFLICT, leaves no marker and releases the lease', () => {
    const world = twoTxWorld();
    const p = preview(world);
    const before = captureTables({destIds: [world.destId]});
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.resetApiCallCounts();
    gas.stubs.getScriptLock().setTryLockResults([true, false]);
    const result = runReimport(world, p.token);
    assert.deepEqual(result, {ok: false, code: 'LEASE_CONFLICT', waitMinutes: 1, staleLease: false});
    assert.equal(readMarkerRaw('file1'), null);
    assert.deepEqual(call('activeLeases_', []).filter((lease) =>
      String(lease.fileId) === 'file1'), []);
    assert.deepEqual(captureTables({destIds: [world.destId]}), before);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(gas.stubs.getApiCallCounts().batchUpdate, 0);
    const releases = auditRows().filter((row) => String(row[2]) === 'LEASE_RELEASE');
    assert.equal(releases.length, 1);
    assert.equal(releases[0][11], 'REIMPORT_DONE');
  });

};
