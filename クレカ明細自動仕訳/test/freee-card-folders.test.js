'use strict';

/**
 * 勘定科目 CSV のカード候補からカードフォルダを用意する（仕様 1.0 の §10.2・fcf 1〜23）。
 * 値はすべて架空である。
 */
module.exports = ({test, assert, gas}) => {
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
  const withMocks = (overrides, fn) => {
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
  };

  const OWNER = 'owner@example.com';
  const MASTER = 'fcf-master';
  const CUSTOMER_ID = 'K9001';
  const CUSTOMER_NAME = '架空 太郎';
  const TEMPLATE_ID = 'fcf-template';
  const INPUT_SHEET = '入力用シート';
  const HEADER_ROW = 4;
  const SOURCE = 'fcf-secret-source-id';
  const TABLE = 'freeeカード科目';

  const TABLE_HEADERS = ['顧客ID', '勘定科目', 'カード候補', '対応', 'CSVファイル名',
    'CSVのSHA-256', 'CSV登録日時', 'CSV登録者', '対応更新日時', '対応更新者', '版'];

  const ACCOUNTS = ['架空カードA', 'テストカード', 'visaカード', '架空経費', '架空売上'];
  const CANDIDATES = ['架空カードA', 'テストカード', 'visaカード'];

  function master() { return gas.stubs.getSpreadsheet(MASTER); }
  function customerMaster() { return master().getSheetByName('顧客マスター'); }
  function tableSheet() { return master().getSheetByName(TABLE); }
  function auditRows() {
    const sheet = master().getSheetByName('監査ログ');
    return sheet.getDataRange().getValues().slice(1)
      .filter((row) => row[0] !== '' && row[0] !== null && row[0] !== undefined);
  }
  function auditOf(type) { return auditRows().filter((row) => String(row[2]) === type); }
  function tableRowValues(rowNumber = 2) {
    return plain(tableSheet().getRange(rowNumber, 1, 1, 11).getValues()[0]);
  }
  function tableRowObject(rowNumber = 2) {
    const values = tableRowValues(rowNumber);
    return {
      customerId: values[0],
      accountNames: JSON.parse(String(values[1])),
      candidates: JSON.parse(String(values[2])),
      mappings: JSON.parse(String(values[3])),
      version: values[10]
    };
  }

  function buildWorld() {
    gas.stubs.reset();
    gas.stubs.createSpreadsheet(MASTER, {sheets: [{name: '仮', values: [['x']]}]});
    gas.stubs.setActiveSpreadsheet(MASTER);
    call('setMasterSpreadsheetId', [MASTER]);
    call('provisionMasterSheets');
    gas.stubs.setSpreadsheetOwner(MASTER, OWNER);
    gas.stubs.setActiveUser(OWNER);
    gas.evaluate(
      "SETTINGS.EXECUTION_TIMEOUT_SECONDS=300;" +
      "SETTINGS.SAFETY_MARGIN_SECONDS=60;" +
      "SETTINGS.TX_INDEX_SPREADSHEET_ID='fcf-txidx';" +
      "SETTINGS.SNAPSHOT_SPREADSHEET_ID='fcf-snap';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='fcf-corpus';" +
      "SETTINGS.PARALLEL_WORK_FOLDER_ID='';" +
      'SETTINGS.FAULT_INJECTION=null;');
    gas.stubs.createSpreadsheet('fcf-txidx', {sheets: []});
    gas.stubs.createSpreadsheet('fcf-snap', {sheets: []});
    gas.stubs.createFolder('fcf-corpus', {fileIds: []});
    const templateValues = Array.from({length: HEADER_ROW}, () => blank(10));
    templateValues[0][1] = '○○カード';
    templateValues[HEADER_ROW - 1] = ['', '利用日', 'freee取引先名', '摘要', '金額',
      'メモ', '内部ID', '税区分', '勘定科目', '消費税'];
    gas.stubs.createSpreadsheet(TEMPLATE_ID, {
      name: CUSTOMER_NAME + '_雛形',
      sheets: [
        {name: INPUT_SHEET, values: templateValues, maxRows: 20, maxColumns: 10},
        {name: '取引先一覧', values: [['元店名', '取引先名'], ['既知店', '株式会社既知店']]}
      ]
    });
    gas.stubs.createFolder('fcf-dest-parent', {fileIds: [TEMPLATE_ID]});
    call('registerTestCustomer', [{
      customerId: CUSTOMER_ID,
      customerName: CUSTOMER_NAME,
      active: true,
      sourceFolderId: SOURCE,
      destinationSpreadsheetId: TEMPLATE_ID,
      destinationSheetName: INPUT_SHEET,
      partnerListSheetName: '取引先一覧',
      columns: {B: 2, F: 3, I: 4, K: 5, M: 6, txId: 7, G: 8},
      headerRow: HEADER_ROW,
      dataStartRow: HEADER_ROW + 1,
      rowScanLastColumn: 10,
      rowScanExcludedColumns: [8, 9, 10],
      reviewers: OWNER,
      admins: OWNER
    }]);
    gas.stubs.createFolder(SOURCE, {name: '架空明細', subFolderIds: []});
    resetCounters();
  }

  function resetCounters() {
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetWriteLog();
    gas.stubs.resetDriveOps();
    gas.stubs.clearLogs();
  }

  function addFolder(id, name, options = {}) {
    const spec = {
      name: name,
      parentId: options.parentId === undefined ? SOURCE : options.parentId,
      fileIds: options.fileIds || [],
      subFolderIds: options.subFolderIds || [],
      trashed: options.trashed === true
    };
    return gas.stubs.createFolder(id, spec);
  }

  function addFile(folderId, fileId, options = {}) {
    gas.stubs.createFile(fileId, {
      name: options.name || (fileId + '.csv'),
      bytes: Buffer.from(options.content || 'x', 'utf8'),
      contentType: options.contentType || 'text/csv',
      trashed: options.trashed === true,
      lastUpdated: new Date(Date.now() - 60 * 60 * 1000),
      targetId: options.targetId,
      targetMimeType: options.targetMimeType
    });
    gas.stubs.getFolder(folderId).fileIds.push(fileId);
    return fileId;
  }

  function addShortcut(folderId, fileId) {
    gas.stubs.createFile(fileId, {
      name: fileId + ' shortcut',
      contentType: 'application/vnd.google-apps.shortcut',
      targetId: 'target-' + fileId,
      targetMimeType: 'application/vnd.google-apps.spreadsheet',
      lastUpdated: new Date(Date.now() - 60 * 60 * 1000)
    });
    gas.stubs.getFolder(folderId).fileIds.push(fileId);
    return fileId;
  }

  function seedTable(rows) {
    const sheet = master().insertSheet(TABLE, {maxRows: 50, maxColumns: 11});
    sheet.getRange(1, 1, 1, 11).setValues([TABLE_HEADERS.slice()]);
    sheet.getRange(2, 1, rows.length, 11).setValues(rows.map((row) => {
      const padded = blank(11);
      row.forEach((value, index) => { padded[index] = value; });
      return padded;
    }));
    return sheet;
  }

  function tableRow(overrides = {}) {
    const row = blank(11);
    row[0] = overrides.customerId === undefined ? CUSTOMER_ID : overrides.customerId;
    row[1] = typeof overrides.accountNames === 'string' ? overrides.accountNames :
      JSON.stringify(overrides.accountNames || ACCOUNTS);
    row[2] = typeof overrides.candidates === 'string' ? overrides.candidates :
      JSON.stringify(overrides.candidates || CANDIDATES);
    row[3] = typeof overrides.mappings === 'string' ? overrides.mappings :
      JSON.stringify(overrides.mappings || {});
    row[4] = overrides.fileName === undefined ? '勘定科目.csv' : overrides.fileName;
    row[5] = overrides.sha256 === undefined ? 'a'.repeat(64) : overrides.sha256;
    row[6] = overrides.uploadedAt === undefined ? '2026-01-01T00:00:00+09:00' : overrides.uploadedAt;
    row[7] = overrides.uploadedBy === undefined ? 'old@example.com' : overrides.uploadedBy;
    row[8] = overrides.mappingUpdatedAt === undefined ? '' : overrides.mappingUpdatedAt;
    row[9] = overrides.mappingUpdatedBy === undefined ? '' : overrides.mappingUpdatedBy;
    row[10] = overrides.version === undefined ? 1 : overrides.version;
    return row;
  }

  function preview(names, version) {
    return call('webAppFreeeCardFoldersPreview', [CUSTOMER_ID, names, version]);
  }
  function run(names, version, token) {
    return call('webAppFreeeCardFoldersRun', [CUSTOMER_ID, names, version, token]);
  }
  function startCardNames() {
    return call('webAppFreeeCardNamesStart', [CUSTOMER_ID]);
  }
  function sourceFolderNames() {
    const folder = gas.stubs.getFolder(SOURCE);
    return folder.subFolderIds.map((id) => gas.stubs.getFolder(id).name);
  }
  function sourceFolders() {
    return gas.stubs.getFolder(SOURCE).subFolderIds.map((id) => gas.stubs.getFolder(id));
  }
  function publicPreview(names, version) {
    const result = preview(names, version);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result;
  }
  function mutateBeforeNthLock(nth, mutate, body) {
    const real = gas.context.withScriptLock_;
    let calls = 0;
    gas.context.withScriptLock_ = function(callback) {
      calls += 1;
      if (calls === nth) mutate();
      return real(callback);
    };
    try {
      return body();
    } finally {
      gas.context.withScriptLock_ = real;
    }
  }

  // ================= fcf 1 =================
  test('fcf 1: 初期名の判定は 〇/○/◯ と カード の組み合わせだけ', () => {
    const fn = (name) => gas.call('freeeCardFoldersIsPlaceholder_', [name]);
    ['〇〇〇カード', '○○ カード', '◯カード', '〇〇 カード', '◯◯◯カード'].forEach((name) => {
      assert.equal(fn(name), true, name);
    });
    ['〇〇〇カード2', '〇〇〇カード のコピー', '〇〇銀行カード', 'カード', '',
      'テストカード', '○○カード（旧）'].forEach((name) => {
      assert.equal(fn(name), false, name);
    });
  });

  // ================= fcf 2 =================
  test('fcf 2: 空の判定はファイル・ゴミ箱・読み飛ばす名前・ショートカット・深さ・例外を見る', () => {
    buildWorld();
    addFolder('card', 'カードA');
    const cardHandle = () => gas.context.DriveApp.getFolderById('card');
    const hasNoFiles = (handle) => gas.call('freeeCardFoldersHasNoFiles_', [handle || cardHandle()]);

    assert.equal(hasNoFiles(), true, '空のフォルダ');
    addFolder('empty-child', '空の子', {parentId: 'card'});
    addFolder('empty-grandchild', '空の孫', {parentId: 'empty-child'});
    assert.equal(hasNoFiles(), true, '空の子フォルダだけ');

    buildWorld();
    addFolder('card', 'カードA');
    addFile('card', 'direct-file');
    assert.equal(hasNoFiles(), false, '直下のファイル');

    buildWorld();
    addFolder('card', 'カードA');
    addFolder('child', '子', {parentId: 'card'});
    addFile('child', 'grandchild-file');
    assert.equal(hasNoFiles(), false, '孫のファイル');

    buildWorld();
    addFolder('card', 'カードA');
    addFolder('ignored', 'インポートシート', {parentId: 'card'});
    addFile('ignored', 'ignored-file');
    assert.equal(hasNoFiles(), false, '読み飛ばす名前のフォルダの中のファイル');

    buildWorld();
    addFolder('card', 'カードA');
    addFile('card', 'trashed-file', {trashed: true});
    assert.equal(hasNoFiles(), false, 'ゴミ箱のファイル');

    buildWorld();
    addFolder('card', 'カードA');
    addShortcut('card', 'shortcut-file');
    assert.equal(hasNoFiles(), false, 'ショートカット');

    buildWorld();
    addFolder('card', 'カードA');
    let parent = 'card';
    for (let depth = 1; depth <= 8; depth += 1) {
      const id = 'deep-' + depth;
      addFolder(id, '深さ' + depth, {parentId: parent});
      parent = id;
    }
    assert.equal(hasNoFiles(), true, '8 段目まで（フォルダもファイルも無し）');
    addFolder('deep-9', '深さ9', {parentId: 'deep-8'});
    assert.equal(hasNoFiles(), false, '9 段目のフォルダが残る（深さの上限より深い）');

    buildWorld();
    const broken = {
      getId: () => 'broken-folder',
      getFiles: () => { throw new Error('fcf-get-files-failure'); }
    };
    assert.equal(gas.call('freeeCardFoldersHasNoFiles_', [broken]), false, '例外は false');
  });

  // ================= fcf 3 =================
  test('fcf 3: 計画は初期名 2 個（空）と候補 3 件で改名 2・作成 1、候補の順', () => {
    buildWorld();
    addFolder('ph-a', '○○カード');
    addFolder('ph-b', '〇〇カード');
    seedTable([tableRow({
      candidates: ['架空カードA', 'テストカード', 'visaカード']
    })]);
    const result = publicPreview(['テストカード', 'visaカード', '架空カードA'], 1);
    assert.equal(result.renameCount, 2);
    assert.equal(result.createCount, 1);
    assert.equal(result.skipCount, 0);
    assert.equal(result.placeholdersLeft, 0);
    assert.deepEqual(result.items, [
      {accountName: '架空カードA', action: 'RENAME', folderName: '○○カード', reason: null},
      {accountName: 'テストカード', action: 'RENAME', folderName: '〇〇カード', reason: null},
      {accountName: 'visaカード', action: 'CREATE', folderName: null, reason: null}
    ]);

    const customer = call('getCustomerById', [CUSTOMER_ID]);
    const row = call('freeeCardNamesRowFor_', [CUSTOMER_ID]);
    const plan = call('freeeCardFoldersPlan_', [customer, row, result.items.map((item) => item.accountName)]);
    assert.deepEqual(plan.items.map((item) => [item.accountName, item.action, item.folderId]), [
      ['架空カードA', 'RENAME', 'ph-a'],
      ['テストカード', 'RENAME', 'ph-b'],
      ['visaカード', 'CREATE', null]
    ]);
    assert.equal(plan.token, result.token);
  });

  // ================= fcf 4 =================
  test('fcf 4: 計画は中にファイルがある初期名フォルダを使わず、残りの数に数える', () => {
    buildWorld();
    addFolder('ph-a', '○○カード');
    addFolder('ph-b', '〇〇カード');
    addFolder('ph-c', '◯◯カード');
    addFile('ph-a', 'blocking-file');
    seedTable([tableRow({
      candidates: ['架空カードA', 'テストカード']
    })]);
    const result = publicPreview(['架空カードA', 'テストカード'], 1);
    assert.equal(result.renameCount, 2);
    assert.equal(result.createCount, 0);
    assert.equal(result.placeholdersLeft, 1, '中にファイルがある 1 個も数える');
    assert.deepEqual(result.items.map((item) => [item.accountName, item.action, item.folderName]), [
      ['架空カードA', 'RENAME', '◯◯カード'],
      ['テストカード', 'RENAME', '〇〇カード']
    ]);
    const customer = call('getCustomerById', [CUSTOMER_ID]);
    const row = call('freeeCardNamesRowFor_', [CUSTOMER_ID]);
    const plan = call('freeeCardFoldersPlan_', [customer, row, ['架空カードA', 'テストカード']]);
    assert.deepEqual(plan.items.map((item) => item.folderId), ['ph-c', 'ph-b'],
      'ファイルがある ph-a を使っている');
  });

  // ================= fcf 5 =================
  test('fcf 5: 計画の SKIP 4 種と MAPPED_ELSEWHERE の folderName、昔の対応の扱い', () => {
    buildWorld();
    addFolder('existing', 'テストカード');
    addFolder('mapped', '別名カード');
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({
      accountNames: ['重なりカード', '重なり カード', 'テストカード', 'マップ済みカード',
        '古い対応カード', '〇〇〇カード', 'インポート'],
      candidates: ['重なりカード', '重なり カード', 'テストカード', 'マップ済みカード',
        '古い対応カード', '〇〇〇カード', 'インポート'],
      mappings: {
        '別名カード': 'マップ済みカード',
        '昔のカード': '古い対応カード'
      }
    })]);
    const result = publicPreview([
      '重なりカード', '重なり カード', 'テストカード', 'マップ済みカード',
      '古い対応カード', '〇〇〇カード', 'インポート'
    ], 1);
    const byName = {};
    result.items.forEach((item) => { byName[item.accountName] = item; });
    assert.deepEqual(byName['重なりカード'],
      {accountName: '重なりカード', action: 'SKIP', folderName: null, reason: 'AMBIGUOUS_NAME'});
    assert.deepEqual(byName['重なり カード'],
      {accountName: '重なり カード', action: 'SKIP', folderName: null, reason: 'AMBIGUOUS_NAME'});
    assert.deepEqual(byName['テストカード'],
      {accountName: 'テストカード', action: 'SKIP', folderName: null, reason: 'FOLDER_EXISTS'});
    assert.deepEqual(byName['マップ済みカード'],
      {accountName: 'マップ済みカード', action: 'SKIP', folderName: '別名カード',
        reason: 'MAPPED_ELSEWHERE'});
    assert.deepEqual(byName['古い対応カード'],
      {accountName: '古い対応カード', action: 'RENAME', folderName: '〇〇〇カード', reason: null},
      '今は無いフォルダに残った古い対応は MAPPED_ELSEWHERE にしない');
    assert.deepEqual(byName['〇〇〇カード'],
      {accountName: '〇〇〇カード', action: 'SKIP', folderName: null, reason: 'NAME_UNUSABLE'});
    assert.deepEqual(byName['インポート'],
      {accountName: 'インポート', action: 'SKIP', folderName: null, reason: 'NAME_UNUSABLE'});
    assert.equal(result.skipCount, 6);
    assert.equal(result.renameCount, 1);
  });

  // ================= fcf 6 =================
  test('fcf 6: ゴミ箱の初期名フォルダは改名せず、ゴミ箱の同名フォルダは FOLDER_EXISTS にしない', () => {
    buildWorld();
    addFolder('live-ph', '○○カード');
    addFolder('trashed-ph', '◯◯カード', {trashed: true});
    addFolder('trashed-same', 'テストカード', {trashed: true});
    seedTable([tableRow({candidates: ['テストカード', 'visaカード']})]);
    const p = publicPreview(['テストカード', 'visaカード'], 1);
    assert.equal(p.placeholdersLeft, 0, 'ゴミ箱の初期名フォルダを数えている');
    assert.deepEqual(p.items, [
      {accountName: 'テストカード', action: 'RENAME', folderName: '○○カード', reason: null},
      {accountName: 'visaカード', action: 'CREATE', folderName: null, reason: null}
    ]);
    const result = run(['テストカード', 'visaカード'], 1, p.token);
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => item.status), ['DONE', 'DONE']);
    assert.equal(gas.stubs.getFolder('live-ph').name, 'テストカード');
    assert.equal(gas.stubs.getFolder('trashed-ph').name, '◯◯カード', 'ゴミ箱の初期名を改名した');
    assert.equal(gas.stubs.getFolder('trashed-same').name, 'テストカード', 'ゴミ箱の同名を変えた');
    const writes = gas.stubs.getDriveWrites();
    assert.deepEqual(writes.map((entry) => entry.op).sort(), ['createFolder', 'renameFolder']);
    assert.equal(writes.some((entry) => entry.id === 'trashed-ph' || entry.id === 'trashed-same'),
      false);
  });

  // ================= fcf 7 =================
  test('fcf 7: 下見は Drive もシートも監査も書かず、items に folderId が無い', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow()]);
    resetCounters();
    const beforeAudit = auditRows().length;
    const beforeTable = tableRowValues();
    const result = publicPreview(['架空カードA', 'テストカード'], 1);
    assert.equal(result.items.length, 2);
    result.items.forEach((item) => {
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'folderId'), false,
        'items に folderId がある');
    });
    assert.equal(gas.stubs.getWriteLog().length, 0, 'シートに書いている');
    assert.deepEqual(gas.stubs.getDriveWrites(), [], 'Drive に書いている');
    assert.equal(auditRows().length, beforeAudit, '監査を書いている');
    assert.deepEqual(tableRowValues(), beforeTable, '表が変わっている');
    // 下見の Drive 操作は読みだけ。
    gas.stubs.getDriveOps().forEach((entry) => {
      assert.ok(['getFolderById', 'listFiles', 'listFilesByName'].indexOf(entry.op) >= 0,
        '読み以外の Drive 操作: ' + entry.op);
    });
  });

  // ================= fcf 8 =================
  test('fcf 8: 選び方の誤り・NO_CSV・STALE・NOTHING_TO_DO', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow()]);
    const invalid = (names) => {
      const result = preview(names, 1);
      assert.equal(result.ok, false, JSON.stringify(names));
      assert.equal(result.code, 'SELECTION_INVALID', JSON.stringify(names));
    };
    invalid(null);
    invalid('架空カードA');
    invalid([]);
    invalid(['架空カードA', '架空カードA']);
    invalid(['架空カードA', 123]);
    invalid(['架空カードA', null]);
    invalid(['無い科目']);
    const tooMany = [];
    for (let index = 0; index < 51; index += 1) tooMany.push('架空カードA');
    invalid(tooMany);

    // NO_CSV
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    assert.equal(preview(['架空カードA'], 1).code, 'NO_CSV');
    assert.equal(run(['架空カードA'], 1, 'x').code, 'NO_CSV');

    // STALE
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({version: 2})]);
    assert.equal(preview(['架空カードA'], 1).code, 'STALE');
    assert.equal(preview(['架空カードA'], 0).code, 'STALE');
    assert.equal(run(['架空カードA'], 1, 'x').code, 'STALE');

    // NOTHING_TO_DO
    buildWorld();
    addFolder('existing', '架空カードA');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const nothing = preview(['架空カードA'], 1);
    assert.equal(nothing.ok, false);
    assert.equal(nothing.code, 'NOTHING_TO_DO');
    assert.deepEqual(nothing.detail.items, [
      {accountName: '架空カードA', action: 'SKIP', folderName: null, reason: 'FOLDER_EXISTS'}
    ]);
    assert.equal(Object.prototype.hasOwnProperty.call(nothing.detail.items[0], 'folderId'), false);
    const nothingRun = run(['架空カードA'], 1, 'x');
    assert.equal(nothingRun.ok, false);
    assert.equal(nothingRun.code, 'NOTHING_TO_DO');
  });

  // ================= fcf 9 =================
  test('fcf 9: 実行は改名（ID 不変）と作成、対応の保存と監査 START→MAPPING→END、余った初期名、Drive は改名と作成だけ', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    addFolder('ph2', '◯◯カード');
    addFile('ph2', 'blocking-file');
    addFolder('ph3', '〇〇〇カード');
    seedTable([tableRow({version: 1})]);
    const names = ['架空カードA', 'テストカード', 'visaカード'];
    const p = publicPreview(names, 1);
    assert.equal(p.renameCount, 2);
    assert.equal(p.createCount, 1);
    assert.equal(p.placeholdersLeft, 1);
    resetCounters();
    const beforeFolders = sourceFolders().length;
    const result = run(names, 1, p.token);
    assert.equal(result.ok, true);
    assert.equal(result.auditIncomplete, false);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 3});
    assert.equal(result.placeholdersLeft, 1);
    assert.deepEqual(result.items.map((item) => [
      item.accountName, item.action, item.status, item.reason
    ]), [
      ['架空カードA', 'RENAME', 'DONE', null],
      ['テストカード', 'RENAME', 'DONE', null],
      ['visaカード', 'CREATE', 'DONE', null]
    ]);

    assert.equal(gas.stubs.getFolder('ph1').name, '架空カードA');
    assert.equal(gas.stubs.getFolder('ph1').id, 'ph1', '改名で ID が変わった');
    assert.equal(gas.stubs.getFolder('ph3').name, 'テストカード');
    assert.equal(gas.stubs.getFolder('ph3').id, 'ph3');
    assert.equal(gas.stubs.getFolder('ph2').name, '◯◯カード', '中にファイルがある初期名を変えた');
    assert.equal(sourceFolders().length, beforeFolders + 1, '作ったフォルダの数');
    assert.deepEqual(sourceFolderNames().sort(),
      ['◯◯カード', 'テストカード', '架空カードA', 'visaカード'].sort());

    const row = tableRowObject();
    assert.equal(row.version, 2);
    assert.deepEqual(row.mappings, {
      '架空カードA': '架空カードA',
      'テストカード': 'テストカード',
      'visaカード': 'visaカード'
    });

    const sequence = auditRows()
      .filter((audit) => ['FREEE_CARD_FOLDERS', 'FREEE_CARD_MAPPING']
        .indexOf(String(audit[2])) >= 0)
      .map((audit) => String(audit[2]));
    assert.deepEqual(sequence,
      ['FREEE_CARD_FOLDERS', 'FREEE_CARD_MAPPING', 'FREEE_CARD_FOLDERS']);
    const folderAudits = auditOf('FREEE_CARD_FOLDERS');
    assert.equal(folderAudits.length, 2);
    const startAudit = folderAudits[0];
    const endAudit = folderAudits[1];
    assert.equal(startAudit[3], OWNER);
    assert.equal(String(startAudit[6]), 'CUSTOMER');
    assert.equal(String(startAudit[7]), CUSTOMER_ID);
    assert.equal(String(startAudit[8]), CUSTOMER_ID);
    assert.equal(String(startAudit[11]), 'WEBAPP');
    assert.deepEqual(JSON.parse(String(startAudit[9])), {
      version: 1,
      items: [
        {folderId: 'ph1', folderName: '○○カード'},
        {folderId: 'ph3', folderName: '〇〇〇カード'}
      ]
    });
    assert.deepEqual(JSON.parse(String(startAudit[10])), {
      phase: 'START',
      items: [
        {accountName: '架空カードA', action: 'RENAME', folderId: 'ph1'},
        {accountName: 'テストカード', action: 'RENAME', folderId: 'ph3'},
        {accountName: 'visaカード', action: 'CREATE', folderId: null}
      ]
    });
    const endBefore = String(endAudit[9]);
    assert.equal(endBefore, '');
    const endAfter = JSON.parse(String(endAudit[10]));
    assert.equal(endAfter.phase, 'END');
    assert.deepEqual(endAfter.mapping, {status: 'SAVED', changed: 3});
    assert.equal(endAfter.items.length, 3);
    assert.deepEqual(endAfter.items.map((item) => [item.accountName, item.action, item.status, item.reason]), [
      ['架空カードA', 'RENAME', 'DONE', null],
      ['テストカード', 'RENAME', 'DONE', null],
      ['visaカード', 'CREATE', 'DONE', null]
    ]);
    const createdId = endAfter.items[2].folderId;
    assert.ok(createdId && createdId !== 'ph1' && createdId !== 'ph3');
    assert.equal(gas.stubs.getFolder(createdId).name, 'visaカード');
    assert.equal(gas.stubs.getFolder(createdId).id, createdId);

    const writes = gas.stubs.getDriveWrites();
    assert.equal(writes.length, 3);
    writes.forEach((entry) => {
      assert.ok(['renameFolder', 'createFolder'].indexOf(entry.op) >= 0,
        'S1 に反する Drive 書込: ' + entry.op);
    });
    assert.equal(writes.filter((entry) => entry.op === 'renameFolder').length, 2);
    assert.equal(writes.filter((entry) => entry.op === 'createFolder').length, 1);
    gas.stubs.getDriveOps().forEach((entry) => {
      assert.ok(['getFolderById', 'listFiles', 'listFilesByName', 'renameFolder', 'createFolder']
        .indexOf(entry.op) >= 0, 'S1 に反する Drive 操作: ' + entry.op);
    });
    assert.deepEqual(gas.stubs.getDriveRemovedIds(), [], 'S1 に反する削除');
  });

  // ================= fcf 10 =================
  test('fcf 10: 今ある別の対応は変えず、同じ鍵の古い対応は新しい値に変わる', () => {
    buildWorld();
    addFolder('existing', '既存カード');
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({
      candidates: ['架空カードA', 'テストカード'],
      mappings: {'架空カードA': 'テストカード', '既存カード': '別の科目'}
    })]);
    const names = ['架空カードA', 'テストカード'];
    const p = publicPreview(names, 1);
    assert.deepEqual(p.items.map((item) => [item.action, item.folderName]), [
      ['RENAME', '〇〇〇カード'],
      ['CREATE', null]
    ]);
    const result = run(names, 1, p.token);
    assert.equal(result.ok, true);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 2});
    assert.equal(gas.stubs.getFolder('existing').name, '既存カード');
    const row = tableRowObject();
    assert.equal(row.version, 2);
    assert.deepEqual(row.mappings, {
      '架空カードA': '架空カードA',
      '既存カード': '別の科目',
      'テストカード': 'テストカード'
    });
  });

  // ================= fcf 11 =================
  test('fcf 11: 下見の後にフォルダが増えた・中にファイルが入った・版が変わった・token が空やでたらめ → 何も変えない', () => {
    function baseWorld() {
      buildWorld();
      addFolder('ph', '〇〇カード');
      seedTable([tableRow({candidates: ['架空カードA', 'テストカード']})]);
    }

    // フォルダが増えた（計画の候補が 1 件 SKIP に変わり、別の件は残る）。
    baseWorld();
    const pAdded = publicPreview(['架空カードA', 'テストカード'], 1);
    addFolder('added', '架空カードA');
    resetCounters();
    const addedResult = run(['架空カードA', 'テストカード'], 1, pAdded.token);
    assert.equal(addedResult.ok, false);
    assert.equal(addedResult.code, 'CHANGED_SINCE_PREVIEW');
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇カード');
    assert.equal(gas.stubs.getFolder('added').name, '架空カードA');
    assert.equal(sourceFolderNames().indexOf('テストカード'), -1);
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 0, '監査を書いている');
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);

    // 初期名フォルダにファイルが入った（改名から作成に変わる）。
    baseWorld();
    const pFilled = publicPreview(['架空カードA'], 1);
    addFile('ph', 'late-file');
    resetCounters();
    const filledResult = run(['架空カードA'], 1, pFilled.token);
    assert.equal(filledResult.code, 'CHANGED_SINCE_PREVIEW');
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇カード');
    assert.equal(sourceFolderNames().indexOf('架空カードA'), -1);
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 0);

    // 版が変わった。
    baseWorld();
    const pVersion = publicPreview(['架空カードA'], 1);
    master().getSheetByName(TABLE).getRange(2, 11).setValue(2);
    resetCounters();
    const staleResult = run(['架空カードA'], 1, pVersion.token);
    assert.equal(staleResult.code, 'STALE');
    const stalePreview = preview(['架空カードA'], 1);
    assert.equal(stalePreview.code, 'STALE');
    const tokenMismatch = run(['架空カードA'], 2, pVersion.token);
    assert.equal(tokenMismatch.code, 'CHANGED_SINCE_PREVIEW');
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇カード');
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 0);

    // token が空・でたらめ・文字でない。
    baseWorld();
    const pGood = publicPreview(['架空カードA'], 1);
    resetCounters();
    ['', 'でたらめ', null, 123].forEach((badToken) => {
      const result = run(['架空カードA'], 1, badToken);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'CHANGED_SINCE_PREVIEW', JSON.stringify(badToken));
    });
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇カード');
    assert.equal(sourceFolderNames().indexOf('架空カードA'), -1);
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 0);
    assert.equal(typeof pGood.token, 'string');
  });

  // ================= fcf 12 =================
  test('fcf 12: 始めの監査が書けなければ Drive の書込は 0（S7）', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    const beforeTable = tableRowValues();
    const beforeAudit = auditRows().length;
    const error = withMocks({
      appendAuditRowsUnlocked_: function() { throw new Error('fcf-audit-failure'); }
    }, () => caught(() => run(['架空カードA'], 1, p.token)));
    assert.ok(error, '例外になっていない');
    assert.equal(error.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.deepEqual(gas.stubs.getDriveWrites(), [], 'Drive に書いている');
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇〇カード');
    assert.equal(sourceFolderNames().indexOf('架空カードA'), -1);
    assert.deepEqual(tableRowValues(), beforeTable);
    assert.equal(auditRows().length, beforeAudit);
  });

  // ================= fcf 13 =================
  test('fcf 13: 1 件目の直前に同名フォルダができたら SKIPPED・FOLDER_EXISTS で、ほかの件は進む', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    addFolder('ph2', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード']})]);
    const names = ['架空カードA', 'テストカード'];
    const p = publicPreview(names, 1);
    resetCounters();
    const result = mutateBeforeNthLock(2, () => addFolder('added', '架空カードA'), () =>
      run(names, 1, p.token));
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.accountName, item.status, item.reason]), [
      ['架空カードA', 'SKIPPED', 'FOLDER_EXISTS'],
      ['テストカード', 'DONE', null]
    ]);
    assert.equal(result.placeholdersLeft, 1);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 1});
    assert.equal(gas.stubs.getFolder('ph1').name, '○○カード', '別名のフォルダがあるのに改名した');
    assert.equal(gas.stubs.getFolder('added').name, '架空カードA');
    assert.equal(gas.stubs.getFolder('ph2').name, 'テストカード');
    assert.equal(sourceFolderNames().filter((name) => name === '架空カードA').length, 1);
    assert.deepEqual(tableRowObject().mappings, {'テストカード': 'テストカード'});
    assert.deepEqual(gas.stubs.getDriveWrites().map((entry) => entry.op), ['renameFolder']);
  });

  test('fcf 13: 作成の直前にも同名フォルダを確かめ、作らない', () => {
    buildWorld();
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード']})]);
    const names = ['架空カードA', 'テストカード'];
    const p = publicPreview(names, 1);
    assert.equal(p.createCount, 2);
    resetCounters();
    const result = mutateBeforeNthLock(2, () => addFolder('added', '架空カードA'), () =>
      run(names, 1, p.token));
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.accountName, item.status, item.reason]), [
      ['架空カードA', 'SKIPPED', 'FOLDER_EXISTS'],
      ['テストカード', 'DONE', null]
    ]);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 1});
    assert.equal(sourceFolderNames().filter((name) => name === '架空カードA').length, 1,
      '同名フォルダを二重に作った');
    assert.equal(sourceFolderNames().filter((name) => name === 'テストカード').length, 1);
    assert.deepEqual(gas.stubs.getDriveWrites().map((entry) => entry.op), ['createFolder']);
  });

  test('fcf 13: 初期名フォルダの名前が変わっていたら TARGET_CHANGED', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    const result = mutateBeforeNthLock(2,
      () => gas.stubs.setFolderOptions('ph', {name: '別の名前'}),
      () => run(['架空カードA'], 1, p.token));
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.status, item.reason]),
      [['SKIPPED', 'TARGET_CHANGED']]);
    assert.equal(result.placeholdersLeft, 1);
    assert.deepEqual(result.mapping, {status: 'NONE'});
    assert.equal(gas.stubs.getFolder('ph').name, '別の名前');
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);
  });

  test('fcf 13: 初期名フォルダにファイルが入っていたら NOT_EMPTY', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    const result = mutateBeforeNthLock(2, () => addFile('ph', 'late-file'),
      () => run(['架空カードA'], 1, p.token));
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.status, item.reason]),
      [['SKIPPED', 'NOT_EMPTY']]);
    assert.equal(result.placeholdersLeft, 1);
    assert.deepEqual(result.mapping, {status: 'NONE'});
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇〇カード');
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 0);
  });

  // ================= fcf 14 =================
  test('fcf 14: 改名の直後にファイルが入ったら FILLED_DURING_RENAME で対応を保存しない', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    let injected = false;
    gas.stubs.onDriveOp((entry) => {
      if (entry.op === 'renameFolder' && !injected) {
        injected = true;
        addFile('ph', 'filled-during-rename');
      }
    });
    let result;
    try {
      result = run(['架空カードA'], 1, p.token);
    } finally {
      gas.stubs.onDriveOp(null);
    }
    assert.equal(result.ok, true);
    assert.equal(injected, true);
    assert.deepEqual(result.items.map((item) => [item.status, item.reason]),
      [['FAILED', 'FILLED_DURING_RENAME']]);
    assert.equal(result.placeholdersLeft, 1);
    assert.deepEqual(result.mapping, {status: 'NONE'});
    assert.equal(gas.stubs.getFolder('ph').name, '架空カードA', '名前を戻している');
    assert.ok(gas.stubs.getFolder('ph').fileIds.indexOf('filled-during-rename') >= 0);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 0);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 2);
  });

  // ================= fcf 15 =================
  test('fcf 15: 2 件目の改名が例外（before）→ 1 件目は保存、2 件目 FAILED、3 件目 STOPPED、再実行で二重にしない', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    addFolder('ph2', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード', 'visaカード']})]);
    const names = ['架空カードA', 'テストカード', 'visaカード'];
    const p1 = publicPreview(names, 1);
    assert.equal(p1.renameCount, 2);
    assert.equal(p1.createCount, 1);
    resetCounters();
    gas.stubs.setFolderMutationFailure('rename', {onCall: 2, mode: 'before'});
    const first = run(names, 1, p1.token);
    assert.equal(first.ok, true);
    assert.deepEqual(first.items.map((item) => [item.status, item.reason]), [
      ['DONE', null], ['FAILED', 'DRIVE_ERROR'], ['NOT_DONE', 'STOPPED']
    ]);
    assert.deepEqual(first.mapping, {status: 'SAVED', changed: 1});
    assert.equal(first.placeholdersLeft, 1);
    assert.deepEqual(tableRowObject().mappings, {'架空カードA': '架空カードA'});
    assert.equal(tableRowObject().version, 2);
    assert.equal(gas.stubs.getFolder('ph2').name, '〇〇〇カード');
    assert.equal(sourceFolderNames().indexOf('テストカード'), -1);
    assert.equal(sourceFolderNames().indexOf('visaカード'), -1);

    const p2 = publicPreview(names, 2);
    assert.deepEqual(p2.items.map((item) => [item.accountName, item.action]), [
      ['架空カードA', 'SKIP'], ['テストカード', 'RENAME'], ['visaカード', 'CREATE']
    ]);
    const second = run(names, 2, p2.token);
    assert.equal(second.ok, true);
    assert.deepEqual(second.items.map((item) => item.status), ['SKIPPED', 'DONE', 'DONE']);
    assert.deepEqual(second.mapping, {status: 'SAVED', changed: 2});
    ['架空カードA', 'テストカード', 'visaカード'].forEach((name) => {
      assert.equal(sourceFolderNames().filter((folderName) => folderName === name).length, 1,
        '二重になったフォルダ: ' + name);
    });
  });

  test('fcf 15: 2 件目の改名が例外（after）→ 1 件目は保存、再実行で二重にしない', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    addFolder('ph2', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード', 'visaカード']})]);
    const names = ['架空カードA', 'テストカード', 'visaカード'];
    const p1 = publicPreview(names, 1);
    resetCounters();
    gas.stubs.setFolderMutationFailure('rename', {onCall: 2, mode: 'after'});
    const first = run(names, 1, p1.token);
    assert.deepEqual(first.items.map((item) => [item.status, item.reason]), [
      ['DONE', null], ['FAILED', 'DRIVE_ERROR'], ['NOT_DONE', 'STOPPED']
    ]);
    assert.deepEqual(first.mapping, {status: 'SAVED', changed: 1});
    assert.equal(gas.stubs.getFolder('ph2').name, 'テストカード', 'after で名前は変わっている');
    assert.equal(sourceFolderNames().indexOf('visaカード'), -1);

    const p2 = publicPreview(names, 2);
    assert.deepEqual(p2.items.map((item) => [item.accountName, item.action]), [
      ['架空カードA', 'SKIP'], ['テストカード', 'SKIP'], ['visaカード', 'CREATE']
    ]);
    const second = run(names, 2, p2.token);
    assert.deepEqual(second.items.map((item) => item.status), ['SKIPPED', 'SKIPPED', 'DONE']);
    assert.deepEqual(second.mapping, {status: 'SAVED', changed: 1});
    ['架空カードA', 'テストカード', 'visaカード'].forEach((name) => {
      assert.equal(sourceFolderNames().filter((folderName) => folderName === name).length, 1,
        '二重になったフォルダ: ' + name);
    });
    assert.equal(tableRowObject().version, 3);
  });

  test('fcf 15: 2 件目の作成が例外（before）→ 1 件目は保存、再実行で二重にしない', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード', 'visaカード']})]);
    const names = ['架空カードA', 'テストカード', 'visaカード'];
    const p1 = publicPreview(names, 1);
    assert.deepEqual(p1.items.map((item) => item.action), ['RENAME', 'CREATE', 'CREATE']);
    resetCounters();
    gas.stubs.setFolderMutationFailure('create', {onCall: 1, mode: 'before'});
    const first = run(names, 1, p1.token);
    assert.deepEqual(first.items.map((item) => [item.status, item.reason]), [
      ['DONE', null], ['FAILED', 'DRIVE_ERROR'], ['NOT_DONE', 'STOPPED']
    ]);
    assert.deepEqual(first.mapping, {status: 'SAVED', changed: 1});
    assert.equal(tableRowObject().version, 2);
    assert.equal(sourceFolderNames().indexOf('テストカード'), -1);
    assert.equal(sourceFolderNames().indexOf('visaカード'), -1);

    const p2 = publicPreview(names, 2);
    assert.deepEqual(p2.items.map((item) => item.action), ['SKIP', 'CREATE', 'CREATE']);
    const second = run(names, 2, p2.token);
    assert.deepEqual(second.items.map((item) => item.status), ['SKIPPED', 'DONE', 'DONE']);
    assert.deepEqual(second.mapping, {status: 'SAVED', changed: 2});
    ['架空カードA', 'テストカード', 'visaカード'].forEach((name) => {
      assert.equal(sourceFolderNames().filter((folderName) => folderName === name).length, 1,
        '二重になったフォルダ: ' + name);
    });
  });

  test('fcf 15: 2 件目の作成が例外（after）→ 1 件目は保存、再実行で二重にしない', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード', 'visaカード']})]);
    const names = ['架空カードA', 'テストカード', 'visaカード'];
    const p1 = publicPreview(names, 1);
    resetCounters();
    gas.stubs.setFolderMutationFailure('create', {onCall: 1, mode: 'after'});
    const first = run(names, 1, p1.token);
    assert.deepEqual(first.items.map((item) => [item.status, item.reason]), [
      ['DONE', null], ['FAILED', 'DRIVE_ERROR'], ['NOT_DONE', 'STOPPED']
    ]);
    assert.deepEqual(first.mapping, {status: 'SAVED', changed: 1});
    assert.equal(sourceFolderNames().filter((name) => name === 'テストカード').length, 1,
      'after でフォルダは作られている');
    assert.equal(sourceFolderNames().indexOf('visaカード'), -1);

    const p2 = publicPreview(names, 2);
    assert.deepEqual(p2.items.map((item) => [item.accountName, item.action]), [
      ['架空カードA', 'SKIP'], ['テストカード', 'SKIP'], ['visaカード', 'CREATE']
    ]);
    const second = run(names, 2, p2.token);
    assert.deepEqual(second.items.map((item) => item.status), ['SKIPPED', 'SKIPPED', 'DONE']);
    assert.deepEqual(second.mapping, {status: 'SAVED', changed: 1});
    ['架空カードA', 'テストカード', 'visaカード'].forEach((name) => {
      assert.equal(sourceFolderNames().filter((folderName) => folderName === name).length, 1,
        '二重になったフォルダ: ' + name);
    });
    assert.equal(tableRowObject().version, 3);
  });

  test('fcf 15: 再実行の前に同名フォルダができても二重に作らない', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード', 'visaカード']})]);
    const names = ['架空カードA', 'テストカード', 'visaカード'];
    const p1 = publicPreview(names, 1);
    resetCounters();
    gas.stubs.setFolderMutationFailure('create', {onCall: 1, mode: 'before'});
    const first = run(names, 1, p1.token);
    assert.deepEqual(first.items.map((item) => item.status), ['DONE', 'FAILED', 'NOT_DONE']);

    const p2 = publicPreview(names, 2);
    assert.deepEqual(p2.items.map((item) => item.action), ['SKIP', 'CREATE', 'CREATE']);
    const second = mutateBeforeNthLock(2, () => addFolder('added', 'テストカード'), () =>
      run(names, 2, p2.token));
    assert.equal(second.ok, true);
    assert.deepEqual(second.items.map((item) => [item.status, item.reason]), [
      ['SKIPPED', 'FOLDER_EXISTS'], ['SKIPPED', 'FOLDER_EXISTS'], ['DONE', null]
    ]);
    assert.deepEqual(second.mapping, {status: 'SAVED', changed: 1});
    ['架空カードA', 'テストカード', 'visaカード'].forEach((name) => {
      assert.equal(sourceFolderNames().filter((folderName) => folderName === name).length, 1,
        '二重になったフォルダ: ' + name);
    });
    assert.equal(gas.stubs.getFolder('added').name, 'テストカード');
  });

  // ================= fcf 16 =================
  test('fcf 16: 名前が変わっていない（ignore）→ VERIFY_FAILED で対応を保存しない', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    gas.stubs.setFolderMutationFailure('rename', {onCall: 1, mode: 'ignore'});
    const result = run(['架空カードA'], 1, p.token);
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.status, item.reason]),
      [['FAILED', 'VERIFY_FAILED']]);
    assert.equal(result.placeholdersLeft, 1);
    assert.deepEqual(result.mapping, {status: 'NONE'});
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇〇カード');
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 0);
    assert.deepEqual(gas.stubs.getDriveWrites(), []);

    // 作成が別の名前で作られた場合も VERIFY_FAILED。
    buildWorld();
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const pCreate = publicPreview(['架空カードA'], 1);
    assert.deepEqual(pCreate.items.map((item) => item.action), ['CREATE']);
    resetCounters();
    gas.stubs.setFolderMutationFailure('create', {onCall: 1, mode: 'ignore'});
    const createResult = run(['架空カードA'], 1, pCreate.token);
    assert.deepEqual(createResult.items.map((item) => [item.status, item.reason]),
      [['FAILED', 'VERIFY_FAILED']]);
    assert.deepEqual(createResult.mapping, {status: 'NONE'});
    assert.equal(sourceFolderNames().indexOf('架空カードA'), -1);
    assert.equal(sourceFolderNames().filter((name) => name === '架空カードA（別名）').length, 1);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 0);
  });

  // ================= fcf 17 =================
  test('fcf 17: 時間切れは残りを NOT_DONE・TIME_BUDGET にし、済んだ分の対応は保存する', () => {
    buildWorld();
    addFolder('ph', '○○カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード']})]);
    const names = ['架空カードA', 'テストカード'];
    const p = publicPreview(names, 1);
    assert.deepEqual(p.items.map((item) => item.action), ['RENAME', 'CREATE']);
    resetCounters();
    const realClock = gas.context.apiClockNow_;
    let now = 1000000;
    gas.context.apiClockNow_ = () => now;
    gas.stubs.onDriveOp((entry) => {
      if (entry.op === 'renameFolder') now += 250000;
    });
    let result;
    try {
      result = run(names, 1, p.token);
    } finally {
      gas.stubs.onDriveOp(null);
      gas.context.apiClockNow_ = realClock;
    }
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.status, item.reason]), [
      ['DONE', null], ['NOT_DONE', 'TIME_BUDGET']
    ]);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 1});
    assert.equal(result.placeholdersLeft, 0);
    assert.equal(gas.stubs.getFolder('ph').name, '架空カードA');
    assert.equal(sourceFolderNames().indexOf('テストカード'), -1);
    assert.deepEqual(tableRowObject().mappings, {'架空カードA': '架空カードA'});
    assert.equal(tableRowObject().version, 2);
  });

  // ================= fcf 18 =================
  test('fcf 18: ロックが取れないと LOCK_BUSY で止まり、残りは STOPPED', () => {
    buildWorld();
    addFolder('ph1', '○○カード');
    addFolder('ph2', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード', 'visaカード']})]);
    const names = ['架空カードA', 'テストカード', 'visaカード'];
    const p = publicPreview(names, 1);
    resetCounters();
    gas.stubs.getScriptLock().setTryLockResults([true, true, false]);
    const result = run(names, 1, p.token);
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.status, item.reason]), [
      ['DONE', null], ['FAILED', 'LOCK_BUSY'], ['NOT_DONE', 'STOPPED']
    ]);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 1});
    assert.equal(gas.stubs.getFolder('ph2').name, '〇〇〇カード');
    assert.equal(sourceFolderNames().indexOf('visaカード'), -1);
    assert.equal(gas.stubs.getScriptLock().locked, false, 'ロックを解放していない');
  });

  test('fcf 18: 1 件ごとにロックを取り直し、入れ子にしない（S11）', () => {
    buildWorld();
    addFolder('ph', '○○カード');
    seedTable([tableRow({candidates: ['架空カードA', 'テストカード']})]);
    const names = ['架空カードA', 'テストカード'];
    const p = publicPreview(names, 1);
    resetCounters();
    const real = gas.context.withScriptLock_;
    let depth = 0;
    let maxDepth = 0;
    let locks = 0;
    gas.context.withScriptLock_ = function(callback) {
      locks += 1;
      depth += 1;
      if (depth > maxDepth) maxDepth = depth;
      try {
        return real(callback);
      } finally {
        depth -= 1;
      }
    };
    let result;
    try {
      result = run(names, 1, p.token);
    } finally {
      gas.context.withScriptLock_ = real;
    }
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => item.status), ['DONE', 'DONE']);
    assert.equal(maxDepth, 1, 'ロックが入れ子になっている');
    assert.equal(locks, 5, '初めの監査・2 件・対応の保存・終わりの監査で 5 回');
    const lock = gas.stubs.getScriptLock();
    assert.equal(lock.tryCount, 5);
    assert.equal(lock.releaseCount, 5);
    assert.equal(lock.locked, false);
  });

  // ================= fcf 19 =================
  test('fcf 19: 対応の保存が STALE → ok: true・mapping FAILED、開き直すと suggestion に出る', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    let bumped = false;
    gas.stubs.onDriveOp((entry) => {
      if (entry.op === 'renameFolder' && !bumped) {
        bumped = true;
        master().getSheetByName(TABLE).getRange(2, 11).setValue(2);
      }
    });
    let result;
    try {
      result = run(['架空カードA'], 1, p.token);
    } finally {
      gas.stubs.onDriveOp(null);
    }
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => item.status), ['DONE']);
    assert.deepEqual(result.mapping, {status: 'FAILED', code: 'STALE'});
    assert.equal(gas.stubs.getFolder('ph').name, '架空カードA');
    const row = tableRowObject();
    assert.equal(row.version, 2);
    assert.deepEqual(row.mappings, {});
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 0);
    const opened = startCardNames();
    const folder = opened.folders.find((item) => item.folderName === '架空カードA');
    assert.ok(folder);
    assert.equal(folder.suggestion, '架空カードA', '候補に無い（フォルダだけできた）');
    assert.equal(folder.savedAccountName, null);
  });

  test('fcf 19: 対応の保存が例外 → 例外を外へ投げず ok: true・mapping FAILED、開き直すと suggestion に出る', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    const result = withMocks({
      freeeCardNamesSave_: function() {
        const error = new Error('fcf-save-failure');
        error.code = 'BOOM';
        throw error;
      }
    }, () => run(['架空カードA'], 1, p.token));
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => item.status), ['DONE']);
    assert.deepEqual(result.mapping, {status: 'FAILED', code: 'BOOM'});
    assert.equal(gas.stubs.getFolder('ph').name, '架空カードA');
    const row = tableRowObject();
    assert.equal(row.version, 1);
    assert.deepEqual(row.mappings, {});
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 0);
    const opened = startCardNames();
    const folder = opened.folders.find((item) => item.folderName === '架空カードA');
    assert.ok(folder);
    assert.equal(folder.suggestion, '架空カードA');
  });

  // ================= fcf 20 =================
  test('fcf 20: 終わりの監査が書けなくても ok: true・auditIncomplete: true', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    const realAppend = gas.context.appendAuditRowsUnlocked_;
    let endAttempts = 0;
    gas.context.appendAuditRowsUnlocked_ = function(entries) {
      if (entries && entries[0] && entries[0].type === 'FREEE_CARD_FOLDERS' &&
          entries[0].after && entries[0].after.phase === 'END') {
        endAttempts += 1;
        throw new Error('fcf-end-audit-failure');
      }
      return realAppend.apply(this, arguments);
    };
    let result;
    try {
      result = run(['架空カードA'], 1, p.token);
    } finally {
      gas.context.appendAuditRowsUnlocked_ = realAppend;
    }
    assert.equal(result.ok, true);
    assert.equal(result.auditIncomplete, true);
    assert.equal(endAttempts, 1);
    assert.deepEqual(result.items.map((item) => item.status), ['DONE']);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 1});
    assert.equal(gas.stubs.getFolder('ph').name, '架空カードA');
    const folderAudits = auditOf('FREEE_CARD_FOLDERS');
    assert.equal(folderAudits.length, 1, 'START だけが残る');
    assert.equal(JSON.parse(String(folderAudits[0][10])).phase, 'START');
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 1);
    assert.equal(tableRowObject().version, 2);
  });

  // ================= fcf 21 =================
  test('fcf 21: オーナーでなければ 2 つの入口とも拒み、Drive も表も読まない（S10）', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    resetCounters();
    gas.stubs.setActiveUser('stranger@example.com');
    const realGetFolder = gas.context.DriveApp.getFolderById;
    let driveCalls = 0;
    gas.context.DriveApp.getFolderById = function(id) {
      driveCalls += 1;
      return realGetFolder.call(this, id);
    };
    const realBatchGet = gas.context.Sheets.Spreadsheets.Values.batchGet;
    const ranges = [];
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      ((request && request.ranges) || []).forEach((range) => ranges.push(String(range)));
      return realBatchGet.call(this, spreadsheetId, request);
    };
    let previewError;
    let runError;
    try {
      previewError = caught(() => preview(['架空カードA'], 1));
      runError = caught(() => run(['架空カードA'], 1, 'token'));
    } finally {
      gas.context.DriveApp.getFolderById = realGetFolder;
      gas.context.Sheets.Spreadsheets.Values.batchGet = realBatchGet;
    }
    assert.equal(previewError.name, 'AuthorizationError');
    assert.equal(runError.name, 'AuthorizationError');
    assert.equal(driveCalls, 0, 'Drive を読んでいる');
    assert.ok(ranges.every((range) => range.indexOf(TABLE) < 0), '表を読んでいる');
    assert.ok(gas.stubs.getWriteLog().every((entry) => entry.sheetName !== TABLE),
      '表に書いている');
    assert.equal(gas.stubs.getDriveWrites().length, 0);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 0);
  });

  test('fcf 21: 有効でない顧客には 2 つの入口とも CUSTOMER_INACTIVE で Drive を読まない（S10）', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    customerMaster().getRange(2, 3).setValue(false);
    resetCounters();
    const realGetFolder = gas.context.DriveApp.getFolderById;
    let driveCalls = 0;
    gas.context.DriveApp.getFolderById = function(id) {
      driveCalls += 1;
      return realGetFolder.call(this, id);
    };
    let previewResult;
    let runResult;
    try {
      previewResult = preview(['架空カードA'], 1);
      runResult = run(['架空カードA'], 1, 'token');
    } finally {
      gas.context.DriveApp.getFolderById = realGetFolder;
    }
    assert.equal(previewResult.ok, false);
    assert.equal(previewResult.code, 'CUSTOMER_INACTIVE');
    assert.equal(runResult.ok, false);
    assert.equal(runResult.code, 'CUSTOMER_INACTIVE');
    assert.equal(driveCalls, 0, 'Drive を読んでいる');
    assert.equal(gas.stubs.getWriteLog().length, 0);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 0);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);
  });

  // ================= fcf 22 =================
  test('fcf 22: Logger にカード名・フォルダ名・ID を出さない（S12）', () => {
    buildWorld();
    addFolder('fcf-secret-ph-id', '〇〇〇カード');
    seedTable([tableRow({
      accountNames: ['架空極秘カード', '架空経費'],
      candidates: ['架空極秘カード']
    })]);
    const p = publicPreview(['架空極秘カード'], 1);
    const result = run(['架空極秘カード'], 1, p.token);
    assert.equal(result.ok, true);
    assert.deepEqual(result.mapping, {status: 'SAVED', changed: 1});
    const logs = gas.stubs.getLogs();
    assert.ok(logs.length >= 1, 'コードと件数のログが無い');
    const forbidden = ['架空極秘カード', '架空経費', '〇〇〇カード', 'fcf-secret-ph-id',
      SOURCE, CUSTOMER_ID, CUSTOMER_NAME, OWNER];
    logs.forEach((line) => {
      forbidden.forEach((text) => {
        assert.equal(line.indexOf(text) < 0, true, 'ログに ' + text + ' が出た: ' + line);
      });
    });

    // 失敗した件のログにも名前・ID を出さない。
    buildWorld();
    addFolder('fcf-secret-ph-2', '◯◯カード');
    seedTable([tableRow({
      accountNames: ['架空極秘カード2'],
      candidates: ['架空極秘カード2']
    })]);
    const p2 = publicPreview(['架空極秘カード2'], 1);
    gas.stubs.setFolderMutationFailure('rename', {onCall: 1, mode: 'before'});
    const failed = run(['架空極秘カード2'], 1, p2.token);
    assert.equal(failed.ok, true);
    assert.deepEqual(failed.items.map((item) => item.status), ['FAILED']);
    const failedLogs = gas.stubs.getLogs();
    assert.ok(failedLogs.length >= 1);
    failedLogs.forEach((line) => {
      ['架空極秘カード2', '◯◯カード', 'fcf-secret-ph-2', SOURCE,
        CUSTOMER_ID, CUSTOMER_NAME, OWNER].forEach((text) => {
        assert.equal(line.indexOf(text) < 0, true, 'ログに ' + text + ' が出た: ' + line);
      });
    });
  });

  // ================= fcf 23 =================
  test('fcf 23: 「インポート」はカードの一覧・この画面・取込の走査に出ず、「インポート2」は出る', () => {
    buildWorld();
    addFolder('imp', 'インポート');
    addFolder('imp2', 'インポート2');
    addFolder('ph', '○○カード');
    addFolder('imp2-sub', 'インポート', {parentId: 'imp2'});
    addFile('imp', 'file-in-import');
    addFile('imp2', 'file-in-import2');
    addFile('imp2-sub', 'file-in-nested-import');
    seedTable([tableRow({
      accountNames: ['インポート', 'インポート2', 'テストカード', '架空経費'],
      candidates: ['インポート', 'インポート2', 'テストカード'],
      mappings: {'インポート': 'テストカード'}
    })]);

    // カードの一覧（一覧の入口と freee のカード名の画面）
    const listed = call('webAppListFolder', [CUSTOMER_ID, '']);
    assert.equal(listed.kind, 'FOLDERS');
    assert.deepEqual(listed.folders.map((folder) => folder.folderName).sort(),
      ['インポート2', '○○カード'].sort());
    const start = startCardNames();
    assert.deepEqual(start.folders.map((folder) => folder.folderName).sort(),
      ['インポート2', '○○カード'].sort());
    assert.deepEqual(start.orphans, [
      {folderName: 'インポート', accountName: 'テストカード', valid: true}
    ]);

    // この画面の live と計画
    const customer = call('getCustomerById', [CUSTOMER_ID]);
    const live = call('freeeCardFoldersLive_', [customer]);
    assert.deepEqual(live.map((entry) => entry.folderId).sort(), ['imp2', 'ph'].sort());
    const p = publicPreview(['インポート', 'インポート2', 'テストカード'], 1);
    assert.deepEqual(p.items, [
      {accountName: 'インポート', action: 'SKIP', folderName: null, reason: 'NAME_UNUSABLE'},
      {accountName: 'インポート2', action: 'SKIP', folderName: null, reason: 'FOLDER_EXISTS'},
      {accountName: 'テストカード', action: 'RENAME', folderName: '○○カード', reason: null}
    ]);

    // 取込の走査
    const scanned = call('scanUnprocessedFiles', [CUSTOMER_ID]).map((item) => item.fileId);
    assert.equal(scanned.indexOf('file-in-import'), -1, 'インポートの中を読んでいる');
    assert.equal(scanned.indexOf('file-in-nested-import'), -1,
      'インポート2 の中のインポートを読んでいる');
    assert.ok(scanned.indexOf('file-in-import2') >= 0, 'インポート2 を読んでいない');
  });

  // ================= fcf 24 =================
  test('fcf 24: 空の確かめの間に名前を変えられた・ゴミ箱に入れられたら TARGET_CHANGED で顧客の名前が残る', () => {
    // 顧客が名前を変えた。
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const pRenamed = publicPreview(['架空カードA'], 1);
    resetCounters();
    let listCalls = 0;
    gas.stubs.onDriveOp((entry) => {
      if (entry.op === 'listFiles' && entry.id === 'ph') {
        listCalls += 1;
        if (listCalls === 2) {
          gas.stubs.setFolderOptions('ph', {name: '顧客が付けた名前'});
        }
      }
    });
    let renamedResult;
    try {
      renamedResult = run(['架空カードA'], 1, pRenamed.token);
    } finally {
      gas.stubs.onDriveOp(null);
    }
    assert.equal(renamedResult.ok, true);
    assert.ok(listCalls >= 2, '空の確かめの間に割り込んでいない');
    assert.deepEqual(renamedResult.items.map((item) => [item.status, item.reason]),
      [['SKIPPED', 'TARGET_CHANGED']]);
    assert.equal(gas.stubs.getFolder('ph').name, '顧客が付けた名前', '顧客の名前が残らない');
    assert.deepEqual(renamedResult.mapping, {status: 'NONE'});
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);

    // 顧客がゴミ箱に入れた。
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const pTrashed = publicPreview(['架空カードA'], 1);
    resetCounters();
    listCalls = 0;
    gas.stubs.onDriveOp((entry) => {
      if (entry.op === 'listFiles' && entry.id === 'ph') {
        listCalls += 1;
        if (listCalls === 2) {
          gas.stubs.setFolderOptions('ph', {trashed: true});
        }
      }
    });
    let trashedResult;
    try {
      trashedResult = run(['架空カードA'], 1, pTrashed.token);
    } finally {
      gas.stubs.onDriveOp(null);
    }
    assert.equal(trashedResult.ok, true);
    assert.ok(listCalls >= 2);
    assert.deepEqual(trashedResult.items.map((item) => [item.status, item.reason]),
      [['SKIPPED', 'TARGET_CHANGED']]);
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇〇カード');
    assert.equal(gas.stubs.getFolder('ph').trashed, true);
    assert.deepEqual(trashedResult.mapping, {status: 'NONE'});
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);
  });

  // ================= fcf 25 =================
  test('fcf 25: 改名の前・後で中を読めないときは CHECK_FAILED で対応を保存しない', () => {
    function wrapDrive(shouldThrow) {
      const realDrive = gas.context.DriveApp;
      const realGetFolderById = realDrive.getFolderById;
      const wrapHandle = (handle) => {
        const copy = Object.create(handle);
        copy.getFiles = function() {
          if (shouldThrow(handle)) throw new Error('fcf-content-unreadable');
          return handle.getFiles();
        };
        return copy;
      };
      const wrapped = Object.create(realDrive);
      wrapped.getFolderById = function(id) {
        const handle = realGetFolderById.call(realDrive, id);
        if (String(id) === SOURCE) {
          const sourceCopy = Object.create(handle);
          sourceCopy.getFolders = function() {
            const iterator = handle.getFolders();
            return {
              hasNext: function() { return iterator.hasNext(); },
              next: function() { return wrapHandle(iterator.next()); }
            };
          };
          return sourceCopy;
        }
        return wrapHandle(handle);
      };
      return wrapped;
    }

    // 改名の前。
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const beforePreview = publicPreview(['架空カードA'], 1);
    resetCounters();
    let failBefore = false;
    const beforeDrive = wrapDrive(() => failBefore);
    const beforeResult = mutateBeforeNthLock(2, () => { failBefore = true; }, () =>
      withMocks({DriveApp: beforeDrive}, () => run(['架空カードA'], 1, beforePreview.token)));
    assert.equal(beforeResult.ok, true);
    assert.deepEqual(beforeResult.items.map((item) => [item.status, item.reason]),
      [['SKIPPED', 'CHECK_FAILED']]);
    assert.equal(beforeResult.placeholdersLeft, 1);
    assert.deepEqual(beforeResult.mapping, {status: 'NONE'});
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇〇カード');
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);

    // 改名の後（名前が変わった後の中の確かめ）。
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const afterPreview = publicPreview(['架空カードA'], 1);
    resetCounters();
    const afterDrive = wrapDrive((handle) =>
      String(handle.getId()) === 'ph' && String(handle.getName()) === '架空カードA');
    const afterResult = withMocks({DriveApp: afterDrive}, () =>
      run(['架空カードA'], 1, afterPreview.token));
    assert.equal(afterResult.ok, true);
    assert.deepEqual(afterResult.items.map((item) => [item.status, item.reason]),
      [['FAILED', 'CHECK_FAILED']]);
    assert.equal(afterResult.placeholdersLeft, 1);
    assert.deepEqual(afterResult.mapping, {status: 'NONE'});
    assert.equal(gas.stubs.getFolder('ph').name, '架空カードA', '改名はしている');
    assert.deepEqual(gas.stubs.getDriveWrites().map((entry) => entry.op), ['renameFolder']);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 1);
    assert.equal(auditOf('FREEE_CARD_MAPPING').length, 0);

    // 状態そのものの確かめ（§15.1-3）。
    assert.equal(gas.call('freeeCardFoldersContentState_', [{
      getId: () => 'fcf-broken-state',
      getFiles: () => { throw new Error('fcf-broken'); }
    }]), 'UNKNOWN');
  });

  // ================= fcf 26 =================
  test('fcf 26: 違う名前の候補 51 件は SELECTION_INVALID で、50 件は通る', () => {
    buildWorld();
    const many = Array.from({length: 51}, (_, index) =>
      '架空カード' + String(index + 1).padStart(2, '0'));
    seedTable([tableRow({accountNames: many, candidates: many})]);
    const result51 = preview(many, 1);
    assert.equal(result51.ok, false);
    assert.equal(result51.code, 'SELECTION_INVALID');
    const fifty = many.slice(0, 50);
    const result50 = publicPreview(fifty, 1);
    assert.equal(result50.items.length, 50);
    assert.equal(result50.createCount, 50);
  });

  // ================= fcf 27 =================
  test('fcf 27: 全角・空白・大文字小文字だけ違う同名フォルダは計画でも 1 件の直前でも FOLDER_EXISTS', () => {
    // 計画。
    buildWorld();
    addFolder('existing', 'visa カード');
    seedTable([tableRow({accountNames: ['ＶＩＳＡカード'], candidates: ['ＶＩＳＡカード']})]);
    const planResult = preview(['ＶＩＳＡカード'], 1);
    assert.equal(planResult.ok, false);
    assert.equal(planResult.code, 'NOTHING_TO_DO');
    assert.deepEqual(planResult.detail.items, [
      {accountName: 'ＶＩＳＡカード', action: 'SKIP', folderName: null, reason: 'FOLDER_EXISTS'}
    ]);

    // 1 件の直前。
    buildWorld();
    seedTable([tableRow({accountNames: ['ＶＩＳＡカード'], candidates: ['ＶＩＳＡカード']})]);
    const p = publicPreview(['ＶＩＳＡカード'], 1);
    assert.deepEqual(p.items.map((item) => item.action), ['CREATE']);
    resetCounters();
    const result = mutateBeforeNthLock(2, () => addFolder('added', 'visa カード'), () =>
      run(['ＶＩＳＡカード'], 1, p.token));
    assert.equal(result.ok, true);
    assert.deepEqual(result.items.map((item) => [item.status, item.reason]),
      [['SKIPPED', 'FOLDER_EXISTS']]);
    assert.deepEqual(result.mapping, {status: 'NONE'});
    assert.equal(sourceFolderNames().indexOf('ＶＩＳＡカード'), -1, '似た名前なのに作った');
    assert.equal(gas.stubs.getFolder('added').name, 'visa カード');
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
  });

  // ================= fcf 28 =================
  test('fcf 28: 計画の後・始めの監査のロックの中で版が変わったら STALE で Drive も監査も書かない', () => {
    buildWorld();
    addFolder('ph', '〇〇〇カード');
    seedTable([tableRow({candidates: ['架空カードA']})]);
    const p = publicPreview(['架空カードA'], 1);
    resetCounters();
    const result = mutateBeforeNthLock(1, () => {
      master().getSheetByName(TABLE).getRange(2, 11).setValue(2);
    }, () => run(['架空カードA'], 1, p.token));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'STALE');
    assert.equal(gas.stubs.getFolder('ph').name, '〇〇〇カード');
    assert.equal(sourceFolderNames().indexOf('架空カードA'), -1);
    assert.deepEqual(gas.stubs.getDriveWrites(), []);
    assert.equal(auditOf('FREEE_CARD_FOLDERS').length, 0);
    assert.deepEqual(tableRowObject().mappings, {});
    assert.equal(tableRowObject().version, 2);
  });
};
