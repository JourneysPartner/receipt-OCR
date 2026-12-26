'use strict';

/**
 * 未払金の補助科目にカード名を持つ顧客の対応（仕様 §4〜§7・§9.1 の fcs 1〜14）。
 * 値はすべて架空である。顧客 K9001・架空 太郎・見本カード・見本備品。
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
  const MASTER = 'fcs-master';
  const CUSTOMER_ID = 'K9001';
  const CUSTOMER_NAME = '架空 太郎';
  const TEMPLATE_ID = 'fcs-template';
  const INPUT_SHEET = '入力用シート';
  const HEADER_ROW = 4;
  const SOURCE = 'fcs-source';
  const TABLE = 'freeeカード科目';
  const SUB_HEADER = '補助のカード';
  const PARENT = '未払金';
  const SEP = '／';

  const TABLE_HEADERS = ['顧客ID', '勘定科目', 'カード候補', '対応', 'CSVファイル名',
    'CSVのSHA-256', 'CSV登録日時', 'CSV登録者', '対応更新日時', '対応更新者', '版'];

  const CSV_HEADERS_12 = ['勘定科目', '表示名（決算書）', '小分類', '中分類', '大分類',
    '収入取引相手方勘定科目', '支出取引相手方勘定科目', '税区分', 'ショートカット1',
    'ショートカット2', '入力候補', '補助科目優先タグ'];

  const ACCOUNTS = ['架空カードA', 'テストカード', 'visaカード', '架空経費', '架空売上'];
  const ACCOUNTS_PARENT = [PARENT].concat(ACCOUNTS);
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
    const sheet = tableSheet();
    return plain(sheet.getRange(rowNumber, 1, 1, sheet.getMaxColumns()).getValues()[0]);
  }
  function tableSnapshot() {
    return plain(tableSheet().getDataRange().getValues());
  }
  function tableRowObject(rowNumber = 2) {
    const values = tableRowValues(rowNumber);
    return {
      customerId: values[0],
      accountNames: JSON.parse(String(values[1])),
      candidates: JSON.parse(String(values[2])),
      mappings: JSON.parse(String(values[3])),
      subCardsJson: values[11] === undefined ? '' : String(values[11]),
      version: values[10]
    };
  }

  function buildWorld(options = {}) {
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
      "SETTINGS.TX_INDEX_SPREADSHEET_ID='fcs-txidx';" +
      "SETTINGS.SNAPSHOT_SPREADSHEET_ID='fcs-snap';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='fcs-corpus';" +
      "SETTINGS.PARALLEL_WORK_FOLDER_ID='';" +
      'SETTINGS.FAULT_INJECTION=null;');
    gas.stubs.createSpreadsheet('fcs-txidx', {sheets: []});
    gas.stubs.createSpreadsheet('fcs-snap', {sheets: []});
    gas.stubs.createFolder('fcs-corpus', {fileIds: []});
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
    gas.stubs.createFolder('fcs-dest-parent', {fileIds: [TEMPLATE_ID]});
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
    const folderSpecs = [
      ['fcs-card-test', 'テストカード'],
      ['fcs-card-a', '架空カードA'],
      ['fcs-card-b', '架空カード B ']
    ].concat(options.extraFolders || []);
    const folderObjects = [];
    folderSpecs.forEach(([id, name]) => {
      folderObjects.push(gas.stubs.createFolder(id, {name: name, parentId: SOURCE}));
    });
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetWriteLog();
    gas.stubs.resetDriveOps();
    gas.stubs.clearLogs();
    return {folders: folderSpecs, folderObjects: folderObjects};
  }

  function seedTable(rows, options = {}) {
    const width = options.width === undefined ? 11 : options.width;
    const sheet = master().insertSheet(TABLE, {maxRows: 50, maxColumns: width});
    const headers = TABLE_HEADERS.slice();
    if (width >= 12) headers.push('l1' in options ? options.l1 : SUB_HEADER);
    sheet.getRange(1, 1, 1, width).setValues([headers]);
    if (rows && rows.length) {
      sheet.getRange(2, 1, rows.length, width).setValues(rows.map((row) => {
        const padded = blank(width);
        for (let index = 0; index < width; index += 1) {
          padded[index] = row[index] === undefined ? '' : row[index];
        }
        return padded;
      }));
    }
    return sheet;
  }

  function tableRow(overrides = {}) {
    const row = blank(12);
    row[0] = overrides.customerId === undefined ? CUSTOMER_ID : overrides.customerId;
    row[1] = typeof overrides.accountNames === 'string' ? overrides.accountNames :
      JSON.stringify(overrides.accountNames || ACCOUNTS_PARENT);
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
    row[11] = overrides.subCardsJson !== undefined ? overrides.subCardsJson :
      (overrides.subCards ? JSON.stringify(overrides.subCards) : '');
    return row;
  }

  function csvText(rows) {
    const escape = (value) => {
      const text = String(value);
      return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
    };
    return rows.map((row) => row.map(escape).join(',')).join('\n') + '\n';
  }
  function accountRow(name, displayName) {
    const row = blank(12);
    row[0] = name;
    row[1] = displayName;
    return row;
  }
  function csvBase64(rows) {
    return Buffer.from('\uFEFF' + csvText(rows), 'utf8').toString('base64');
  }
  function uploadRows(rows, expectedVersion, fileName) {
    return call('webAppFreeeCardNamesUploadCsv', [CUSTOMER_ID,
      fileName || '勘定科目.csv', csvBase64(rows), expectedVersion]);
  }
  function start() { return call('webAppFreeeCardNamesStart', [CUSTOMER_ID]); }
  function saveSubCards(subCards, expectedVersion) {
    return call('webAppFreeeCardNamesSaveSubCards', [CUSTOMER_ID, subCards, expectedVersion]);
  }
  function saveMappings(changes, expectedVersion) {
    return call('webAppFreeeCardNamesSave', [CUSTOMER_ID, changes, expectedVersion]);
  }
  function preview(names, version) {
    return call('webAppFreeeCardFoldersPreview', [CUSTOMER_ID, names, version]);
  }
  function runFolders(names, version, token) {
    return call('webAppFreeeCardFoldersRun', [CUSTOMER_ID, names, version, token]);
  }
  function sourceFolderNames() {
    return gas.stubs.getFolder(SOURCE).subFolderIds.map((id) => gas.stubs.getFolder(id).name);
  }
  function withMasterRanges(fn) {
    const real = gas.context.Sheets.Spreadsheets.Values.batchGet;
    const ranges = [];
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      if (String(spreadsheetId) === MASTER) {
        ((request && request.ranges) || []).forEach((range) => ranges.push(String(range)));
      }
      return real.call(this, spreadsheetId, request);
    };
    try {
      return {result: fn(), ranges: ranges};
    } finally {
      gas.context.Sheets.Spreadsheets.Values.batchGet = real;
    }
  }

  // ================= 記帳・freee 取込用の助け（fcs 11） =================
  function cardFormatRow() {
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
      17: 'generic', 18: 1, 19: OWNER,
      21: '2026-01-01T00:00:00+09:00', 29: 'NEW', 33: '2026-01-01T00:00:00+09:00'
    });
    return row;
  }
  function buildImportWorld(options = {}) {
    const built = buildWorld(options);
    master().getSheetByName('カード形式マスター').appendRow(cardFormatRow());
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetWriteLog();
    return built;
  }
  function folderNamed(world, name) {
    return world.folderObjects.find((folder) => folder.name === name);
  }
  function addCardFile(world, folderName, fileId, options = {}) {
    const folder = folderNamed(world, folderName);
    assert.ok(folder, 'カードフォルダが無い: ' + folderName);
    gas.stubs.createFile(fileId, {
      name: options.name || ('三井住友カード202601_' + fileId + '.csv'),
      bytes: Buffer.from(options.content ||
        '利用日,利用店名,金額,使用用途\n2025/12/10,未登録店,1000,仕入れ\n', 'utf8'),
      contentType: 'text/csv',
      lastUpdated: new Date(Date.now() - 60 * 60 * 1000),
      createdTime: '2026-08-01T00:00:00Z'
    });
    folder.fileIds.push(fileId);
    return fileId;
  }
  function importFolder(folderName) {
    const folder = [['テストカード', 'fcs-card-test'],
      ['架空カードA', 'fcs-card-a'], ['架空カード B ', 'fcs-card-b']]
      .find((pair) => pair[0] === folderName);
    return call('webAppRunImport', [CUSTOMER_ID, folder[1], {}]);
  }
  function snapshotSheets(spreadsheetId) {
    const spreadsheet = gas.stubs.getSpreadsheet(spreadsheetId);
    const result = {};
    spreadsheet.getSheets().forEach((sheet) => {
      const range = sheet.getDataRange();
      result[sheet.getName()] = {
        values: plain(range.getValues()),
        formulas: plain(range.getFormulas())
      };
    });
    return result;
  }
  function cloneSnapshot(spreadsheetId) {
    const snapshot = snapshotSheets(spreadsheetId);
    if (snapshot[INPUT_SHEET] && snapshot[INPUT_SHEET].values[0]) {
      snapshot[INPUT_SHEET].values[0][1] = '';
    }
    return snapshot;
  }
  function captureImport(result) {
    return {
      cloneId: result.destinationSpreadsheetId,
      snapshot: cloneSnapshot(result.destinationSpreadsheetId),
      done: result.done,
      total: result.total,
      stoppedBy: result.stoppedBy
    };
  }
  function destinationB1(spreadsheetId) {
    return gas.stubs.getSpreadsheet(spreadsheetId).getSheetByName(INPUT_SHEET).getRange(1, 2);
  }

  // ================= fcs 1 =================
  test('fcs 1: 補助のカードの無い顧客は、開く・CSV 差し替え・対応の保存が今と同じで L は空', () => {
    buildWorld();
    seedTable([tableRow({mappings: {'テストカード': '架空カードA'}, version: 1})], {width: 11});

    const opened = start();
    assert.equal(opened.ok, true);
    assert.deepEqual(opened.candidates, CANDIDATES);
    assert.deepEqual(opened.subCards, []);
    assert.equal(opened.subParent, PARENT);
    assert.equal(opened.subParentAvailable, true);
    assert.deepEqual(opened.csv, {
      fileName: '勘定科目.csv', uploadedAt: '2026-01-01T00:00:00+09:00',
      uploadedBy: 'old@example.com', accountCount: ACCOUNTS_PARENT.length,
      candidateCount: CANDIDATES.length
    });
    assert.deepEqual(opened.folders.map((folder) => folder.folderName),
      ['テストカード', '架空カード B ', '架空カードA']);
    const folderByName = {};
    opened.folders.forEach((folder) => { folderByName[folder.folderName] = folder; });
    assert.equal(folderByName['テストカード'].savedAccountName, '架空カードA');
    assert.equal(folderByName['架空カードA'].suggestion, '架空カードA');

    const csvRows = [
      CSV_HEADERS_12.slice(),
      accountRow('架空カードA', '未払金'),
      accountRow('テストカード', '未払金'),
      accountRow('visaカード', '未払金'),
      accountRow('架空経費', '経費'),
      accountRow('架空売上', '売上')
    ];
    const uploaded = uploadRows(csvRows, 1);
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.version, 2);
    assert.deepEqual(uploaded.invalidMappings, []);
    const afterCsv = tableRowValues(2);
    assert.equal(afterCsv[0], CUSTOMER_ID);
    assert.deepEqual(JSON.parse(afterCsv[1]), ACCOUNTS);
    assert.deepEqual(JSON.parse(afterCsv[2]), CANDIDATES);
    assert.deepEqual(JSON.parse(afterCsv[3]), {'テストカード': '架空カードA'});
    assert.equal(afterCsv[10], 2);
    assert.equal(afterCsv[11], '', 'CSV の差し替えで L が空でない');
    assert.equal(tableSheet().getRange(1, 12).getValue(), SUB_HEADER);

    const saved = saveMappings([{folderName: 'テストカード', accountName: 'visaカード'}], 2);
    assert.equal(saved.ok, true);
    assert.equal(saved.version, 3);
    assert.equal(saved.changed, 1);
    const afterSave = tableRowValues(2);
    assert.deepEqual(JSON.parse(afterSave[1]), ACCOUNTS);
    assert.deepEqual(JSON.parse(afterSave[2]), CANDIDATES);
    assert.deepEqual(JSON.parse(afterSave[3]), {'テストカード': 'visaカード'});
    assert.equal(afterSave[10], 3);
    assert.equal(afterSave[11], '', '対応の保存で L が空でない');
  });

  // ================= fcs 2 =================
  test('fcs 2: L 列の無い 11 列のシートでも読め、最初の登録で L1 と行の JSON が入る', () => {
    buildWorld();
    seedTable([tableRow({mappings: {}, version: 1})], {width: 11});
    assert.equal(tableSheet().getMaxColumns(), 11);

    const watched = withMasterRanges(() => start());
    assert.equal(watched.result.ok, true);
    const tableRanges = watched.ranges.filter((range) => range.indexOf(TABLE) >= 0);
    assert.ok(tableRanges.length >= 1);
    assert.ok(tableRanges.every((range) => range.indexOf('A1:K') >= 0),
      '11 列のシートに A1:L を読んでいる: ' + tableRanges.join(', '));
    assert.equal(tableSheet().getMaxColumns(), 11, '読んだだけで列が増えた');

    const result = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.version, 2);
    assert.equal(result.changed, true);
    assert.equal(result.subCardCount, 1);
    assert.ok(tableSheet().getMaxColumns() >= 12);
    assert.equal(tableSheet().getRange(1, 12).getValue(), SUB_HEADER);
    const row = tableRowValues(2);
    assert.deepEqual(JSON.parse(row[2]), CANDIDATES);
    assert.equal(row[10], 2);
    assert.deepEqual(JSON.parse(row[11]), [{kind: 'PARTNER', name: '見本カード'}]);

    const reopened = start();
    assert.equal(reopened.ok, true);
    assert.deepEqual(reopened.candidates, CANDIDATES.concat([PARENT + SEP + '見本カード']));
    assert.deepEqual(reopened.subCards[0], {
      kind: 'PARTNER', name: '見本カード', label: PARENT + SEP + '見本カード',
      folderName: null
    });
  });

  // ================= fcs 3 =================
  test('fcs 3: L1 に違う文字があれば TABLE_INVALID で何も書かない', () => {
    buildWorld();
    seedTable([tableRow({mappings: {}, version: 1})], {width: 12, l1: '違う見出し'});
    const before = tableSnapshot();
    const auditBefore = auditRows().length;
    gas.stubs.resetWriteLog();

    const opened = start();
    assert.equal(opened.ok, false);
    assert.equal(opened.code, 'TABLE_INVALID');
    const savedSub = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1);
    assert.equal(savedSub.ok, false);
    assert.equal(savedSub.code, 'TABLE_INVALID');
    const uploaded = uploadRows([
      CSV_HEADERS_12.slice(), accountRow('テストカード', '未払金')
    ], 1);
    assert.equal(uploaded.ok, false);
    assert.equal(uploaded.code, 'TABLE_INVALID');
    const savedMapping = saveMappings(
      [{folderName: 'テストカード', accountName: 'テストカード'}], 1);
    assert.equal(savedMapping.ok, false);
    assert.equal(savedMapping.code, 'TABLE_INVALID');

    const error = caught(() => gas.call('freeeCardNamesRowFor_', [CUSTOMER_ID]));
    assert.equal(error.code, 'FREEE_CARD_TABLE_INVALID');
    assert.deepEqual(plain(error.detail), {row: 1, column: 'L', reason: 'HEADER_MISMATCH'});
    assert.deepEqual(tableSnapshot(), before);
    assert.equal(gas.stubs.getWriteLog().length, 0, '何かを書いている');
    assert.equal(auditRows().length, auditBefore, '監査を書いている');
  });

  // ================= fcs 4 =================
  test('fcs 4: 登録・追加・種類の変更・外すで版が 1 ずつ増え、候補は CSV の後ろ、C は CSV 候補のまま', () => {
    buildWorld();
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES, mappings: {}, version: 1
    })], {width: 11});
    const labelSample = PARENT + SEP + '見本カード';
    const labelItem = PARENT + SEP + '見本備品';

    const first = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(first, {ok: true, version: 2, changed: true, subCardCount: 1});
    let row = tableRowValues(2);
    assert.deepEqual(JSON.parse(row[2]), CANDIDATES, 'C が CSV の候補だけでない');
    assert.deepEqual(JSON.parse(row[11]), [{kind: 'PARTNER', name: '見本カード'}]);
    assert.equal(row[10], 2);
    let opened = start();
    assert.deepEqual(opened.candidates, CANDIDATES.concat([labelSample]));
    assert.deepEqual(opened.subCards, [{
      kind: 'PARTNER', name: '見本カード', label: labelSample, folderName: null
    }]);
    assert.equal(opened.csv.candidateCount, CANDIDATES.length);
    assert.equal(opened.subParentAvailable, true);

    const added = saveSubCards([
      {kind: 'PARTNER', name: '見本カード'},
      {kind: 'ITEM', name: '見本備品'}
    ], 2);
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(added.version, 3);
    assert.equal(added.subCardCount, 2);
    opened = start();
    assert.deepEqual(opened.candidates, CANDIDATES.concat([labelSample, labelItem]));
    assert.deepEqual(opened.subCards.map((card) => [card.kind, card.name, card.label]), [
      ['PARTNER', '見本カード', labelSample],
      ['ITEM', '見本備品', labelItem]
    ]);
    assert.deepEqual(JSON.parse(tableRowValues(2)[2]), CANDIDATES);

    const changedKind = saveSubCards([
      {kind: 'ITEM', name: '見本カード'},
      {kind: 'ITEM', name: '見本備品'}
    ], 3);
    assert.equal(changedKind.ok, true, JSON.stringify(changedKind));
    assert.equal(changedKind.version, 4);
    opened = start();
    assert.equal(opened.subCards[0].kind, 'ITEM');
    assert.deepEqual(opened.candidates, CANDIDATES.concat([labelSample, labelItem]));

    const removedOne = saveSubCards([{kind: 'ITEM', name: '見本カード'}], 4);
    assert.equal(removedOne.ok, true, JSON.stringify(removedOne));
    assert.equal(removedOne.version, 5);
    assert.equal(removedOne.subCardCount, 1);
    opened = start();
    assert.deepEqual(opened.candidates, CANDIDATES.concat([labelSample]));
    assert.equal(opened.subCards.length, 1);

    const removedAll = saveSubCards([], 5);
    assert.equal(removedAll.ok, true, JSON.stringify(removedAll));
    assert.equal(removedAll.version, 6);
    assert.equal(removedAll.subCardCount, 0);
    row = tableRowValues(2);
    assert.equal(row[10], 6);
    assert.deepEqual(JSON.parse(row[11]), []);
    opened = start();
    assert.deepEqual(opened.candidates, CANDIDATES);
    assert.deepEqual(opened.subCards, []);

    gas.stubs.resetWriteLog();
    const same = saveSubCards([], 6);
    assert.equal(same.ok, true);
    assert.equal(same.version, 6);
    assert.equal(same.changed, false);
    assert.equal(gas.stubs.getWriteLog().length, 0, '変わらないのに書いている');

    const audits = auditOf('FREEE_CARD_SUB');
    assert.equal(audits.length, 5, '監査の数が違う');
    const last = JSON.parse(String(audits[audits.length - 1][10]));
    assert.equal(last.version, 6);
    assert.deepEqual(last.subCards, []);
  });

  // ================= fcs 5 =================
  test('fcs 5: 版が違えば STALE で書かず、監査が失敗すれば L1 の見出しも書かない', () => {
    buildWorld();
    seedTable([tableRow({mappings: {}, version: 1})], {width: 11});
    const before = tableSnapshot();
    const auditBefore = auditRows().length;
    gas.stubs.resetWriteLog();

    const stale = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 2);
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE');
    assert.equal(saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 0).code, 'STALE');
    assert.equal(gas.stubs.getWriteLog().length, 0, '版が違うのに書いている');
    assert.equal(auditRows().length, auditBefore, '版が違うのに監査を書いている');
    assert.deepEqual(tableSnapshot(), before);

    const error = withMocks({
      appendAuditRowsUnlocked_: function() { throw new Error('fcs-audit-failure'); }
    }, () => caught(() => saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1)));
    assert.ok(error, '例外になっていない');
    assert.equal(error.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.equal(gas.stubs.getWriteLog().length, 0, '監査の失敗後に表や L1 に書いている');
    assert.equal(tableSheet().getMaxColumns(), 11, '監査の失敗後に列を広げている');
    assert.deepEqual(tableSnapshot(), before);
    assert.equal(auditRows().length, auditBefore, '監査を書いている');
  });

  // ================= fcs 6 =================
  test('fcs 6: 1 件の確かめの理由を全部返し、／ を含む名前も組の名前で引ける', () => {
    const normalize = (entry) => call('freeeCardSubNormalize_', [entry]);
    [null, '見本', [], 5].forEach((entry) => {
      assert.equal(normalize(entry).reason, 'ENTRY_INVALID', JSON.stringify(entry));
    });
    [{kind: 'ACCOUNT', name: '見本'}, {}, {kind: 'partner', name: '見本'}].forEach((entry) => {
      assert.equal(normalize(entry).reason, 'KIND_INVALID', JSON.stringify(entry));
    });
    [
      {kind: 'PARTNER', name: 123},
      {kind: 'PARTNER', name: '   '},
      {kind: 'PARTNER', name: '見本\nカード'},
      {kind: 'ITEM', name: '見本　\tカード'}
    ].forEach((entry) => {
      assert.equal(normalize(entry).reason, 'NAME_INVALID', JSON.stringify(entry));
    });
    assert.equal(normalize({kind: 'PARTNER', name: 'あ'.repeat(256)}).reason, 'NAME_TOO_LONG');
    assert.equal(normalize({kind: 'ITEM', name: 'あ'.repeat(31)}).reason, 'NAME_TOO_LONG');
    assert.equal(normalize({kind: 'PARTNER', name: 'あ'.repeat(255)}).ok, true);
    assert.equal(normalize({kind: 'ITEM', name: 'あ'.repeat(30)}).ok, true);
    [
      '見本○カード', '見本〇カード', '見本◯カード', '○○カード',
      'インポートシート', 'インポート'
    ].forEach((name) => {
      assert.equal(normalize({kind: 'PARTNER', name: name}).reason, 'NAME_UNUSABLE', name);
    });
    const trimmed = normalize({kind: 'PARTNER', name: '　見本 カード　'});
    assert.equal(trimmed.ok, true);
    assert.deepEqual(trimmed.value, {kind: 'PARTNER', name: '見本 カード'});
    const widthKept = normalize({kind: 'ITEM', name: 'Ａカード'});
    assert.equal(widthKept.ok, true);
    assert.equal(widthKept.value.name, 'Ａカード');

    buildWorld();
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES, mappings: {}, version: 1
    })], {width: 11});
    const slashName = '見本／カード';
    const saved = saveSubCards([{kind: 'PARTNER', name: slashName}], 1);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const label = PARENT + SEP + slashName;
    const opened = start();
    assert.deepEqual(opened.candidates, CANDIDATES.concat([label]));
    assert.deepEqual(opened.subCards, [{
      kind: 'PARTNER', name: slashName, label: label, folderName: null
    }]);
    const row = call('freeeCardNamesRowFor_', [CUSTOMER_ID]);
    assert.deepEqual(call('freeeCardSubByLabel_', [row, label]), {
      kind: 'PARTNER', name: slashName, label: label
    });
    assert.equal(call('freeeCardSubByLabel_', [row, PARENT + SEP + '見本']), null);
    assert.equal(call('freeeCardFolderNameFor_', [row, label]), slashName);
    assert.equal(call('freeeCardFolderNameFor_', [row, '架空カードA']), '架空カードA');

    const badRows = [
      {subCardsJson: 'not json', reason: 'NOT_ARRAY'},
      {subCardsJson: JSON.stringify(Array.from({length: 51},
        (_, index) => ({kind: 'PARTNER', name: 'カード' + index}))), reason: 'TOO_MANY'},
      {subCardsJson: JSON.stringify([{kind: 'PARTNER', name: '○○カード'}]),
        reason: 'NAME_UNUSABLE'},
      {subCardsJson: JSON.stringify([
        {kind: 'PARTNER', name: '見本'}, {kind: 'ITEM', name: ' 見本 '}
      ]), reason: 'DUPLICATE'},
      {accountNames: ACCOUNTS_PARENT.concat([PARENT + SEP + '見本カード']),
        subCardsJson: JSON.stringify([{kind: 'PARTNER', name: '見本カード'}]),
        reason: 'CONFLICT'}
    ];
    badRows.forEach((bad) => {
      buildWorld();
      seedTable([tableRow(Object.assign({
        accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES, mappings: {}, version: 1
      }, bad))], {width: 12});
      const invalid = start();
      assert.equal(invalid.ok, false, bad.reason);
      assert.equal(invalid.code, 'TABLE_INVALID', bad.reason);
    });
  });

  // ================= fcs 7 =================
  test('fcs 7: 対応に使っている補助のカードは外せず、対応を外した後なら外せる', () => {
    buildWorld();
    const label = PARENT + SEP + '見本カード';
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {'テストカード': label}, version: 1
    })], {width: 12});
    const before = tableSnapshot();
    const auditBefore = auditRows().length;
    gas.stubs.resetWriteLog();

    const blocked = saveSubCards([], 1);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'SUB_IN_USE');
    assert.deepEqual(blocked.detail, {name: label, folderName: 'テストカード'});
    assert.equal(gas.stubs.getWriteLog().length, 0, '使用中なのに書いている');
    assert.equal(auditRows().length, auditBefore);
    assert.deepEqual(tableSnapshot(), before);

    const cleared = saveMappings([{folderName: 'テストカード', accountName: null}], 1);
    assert.equal(cleared.ok, true, JSON.stringify(cleared));
    assert.equal(cleared.version, 2);
    const removed = saveSubCards([], 2);
    assert.equal(removed.ok, true, JSON.stringify(removed));
    assert.equal(removed.version, 3);
    assert.equal(removed.subCardCount, 0);
    const row = tableRowObject(2);
    assert.equal(row.version, 3);
    assert.deepEqual(row.subCardsJson === '' ? [] : JSON.parse(row.subCardsJson), []);
    assert.equal(start().subCards.length, 0);
  });

  // ================= fcs 8 =================
  test('fcs 8: CSV の差し替えで L が残り、CSV_SUB_CONFLICT・CSV_SUB_PARENT_MISSING は書かず、組の名前の対応は invalid に出ない', () => {
    const label = PARENT + SEP + '見本カード';
    const initialSubCards = [{kind: 'PARTNER', name: '見本カード'}];
    const seedSubRow = () => seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: initialSubCards,
      mappings: {'テストカード': label, '架空カードA': '架空カードA'},
      version: 1
    })], {width: 12}).getRange(2, 1).getRow();

    buildWorld();
    seedSubRow();
    const rows = [
      CSV_HEADERS_12.slice(),
      accountRow(PARENT, PARENT),
      accountRow('テストカード', '未払金'),
      accountRow('visaカード', '未払金'),
      accountRow('架空経費', '経費')
    ];
    const uploaded = uploadRows(rows, 1);
    assert.equal(uploaded.ok, true, JSON.stringify(uploaded));
    assert.equal(uploaded.version, 2);
    assert.deepEqual(uploaded.csv && uploaded.csv.candidateCount, 3);
    assert.deepEqual(uploaded.invalidMappings,
      [{folderName: '架空カードA', accountName: '架空カードA'}]);
    const row = tableRowValues(2);
    assert.deepEqual(JSON.parse(row[11]), initialSubCards, 'CSV の差し替えで L が変わった');
    assert.deepEqual(JSON.parse(row[1]), [PARENT, 'テストカード', 'visaカード', '架空経費']);
    assert.deepEqual(JSON.parse(row[2]), [PARENT, 'テストカード', 'visaカード']);
    assert.deepEqual(JSON.parse(row[3]), {
      'テストカード': label, '架空カードA': '架空カードA'
    });

    buildWorld();
    seedSubRow();
    const conflictRows = [
      CSV_HEADERS_12.slice(),
      accountRow(PARENT, PARENT),
      accountRow('テストカード', '未払金'),
      accountRow(label, '経費')
    ];
    let before = tableSnapshot();
    let auditBefore = auditRows().length;
    gas.stubs.resetWriteLog();
    const conflict = uploadRows(conflictRows, 1);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'CSV_SUB_CONFLICT');
    assert.deepEqual(conflict.detail, {name: label});
    assert.equal(gas.stubs.getWriteLog().length, 0, 'CSV_SUB_CONFLICT で書いている');
    assert.equal(auditRows().length, auditBefore);
    assert.deepEqual(tableSnapshot(), before);

    buildWorld();
    seedSubRow();
    const missingParentRows = [
      CSV_HEADERS_12.slice(),
      accountRow('テストカード', '未払金'),
      accountRow('visaカード', '未払金'),
      accountRow('架空経費', '経費')
    ];
    before = tableSnapshot();
    auditBefore = auditRows().length;
    gas.stubs.resetWriteLog();
    const missingParent = uploadRows(missingParentRows, 1);
    assert.equal(missingParent.ok, false);
    assert.equal(missingParent.code, 'CSV_SUB_PARENT_MISSING');
    assert.equal(gas.stubs.getWriteLog().length, 0, 'CSV_SUB_PARENT_MISSING で書いている');
    assert.equal(auditRows().length, auditBefore);
    assert.deepEqual(tableSnapshot(), before);
  });

  // ================= fcs 9 =================
  test('fcs 9: 対応の保存で L と C が変わらず、組の名前の対応を保存して読み直せる', () => {
    buildWorld();
    const label = PARENT + SEP + '見本カード';
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {}, version: 1
    })], {width: 12});
    const before = tableRowValues(2);

    const saved = saveMappings([{folderName: 'テストカード', accountName: label}], 1);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.version, 2);
    assert.equal(saved.changed, 1);
    const row = tableRowValues(2);
    assert.deepEqual(JSON.parse(row[3]), {'テストカード': label});
    assert.equal(row[2], before[2], 'C が変わった');
    assert.equal(row[11], before[11], 'L が変わった');
    assert.equal(row[10], 2);

    const opened = start();
    assert.equal(opened.ok, true, '組の名前の対応を読み直せない: ' + JSON.stringify(opened));
    const folder = opened.folders.find((item) => item.folderName === 'テストカード');
    assert.equal(folder.savedAccountName, label);
    assert.equal(folder.savedValid, true);
    assert.deepEqual(opened.subCards, [{
      kind: 'PARTNER', name: '見本カード', label: label, folderName: 'テストカード'
    }]);
    assert.deepEqual(opened.candidates, CANDIDATES.concat([label]));

    const again = saveMappings([{folderName: 'テストカード', accountName: label}], 2);
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.changed, 0);
    assert.equal(again.version, 2);
  });

  // ================= fcs 10 =================
  test('fcs 10: フォルダ「見本カード」に組の名前を提案し、同名の勘定科目もあれば提案しない', () => {
    buildWorld({extraFolders: [['fcs-card-sample', '見本カード']]});
    const label = PARENT + SEP + '見本カード';
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {}, version: 1
    })], {width: 12});
    const opened = start();
    const folder = opened.folders.find((item) => item.folderName === '見本カード');
    assert.ok(folder, 'フォルダが無い');
    assert.equal(folder.savedAccountName, null);
    assert.equal(folder.suggestion, label);

    buildWorld({extraFolders: [['fcs-card-sample', '見本カード']]});
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT.concat(['見本カード']),
      candidates: CANDIDATES.concat(['見本カード']),
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {}, version: 1
    })], {width: 12});
    const both = start();
    const bothFolder = both.folders.find((item) => item.folderName === '見本カード');
    assert.equal(bothFolder.suggestion, null, '2 つ当たるのに提案している');
  });

  // ================= fcs 11 =================
  test('fcs 11: 複製の B1 に組の名前が入り、書くセルは B1 だけ（S9）', () => {
    const label = PARENT + SEP + '見本カード';
    const world = buildImportWorld();
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {'テストカード': label}, version: 1
    })], {width: 12});
    addCardFile(world, 'テストカード', 'fcs-import-file-1');
    gas.stubs.resetWriteLog();
    const imported = importFolder('テストカード');
    assert.equal(imported.schemaValidation.ok, true);
    const cloneId = imported.destinationSpreadsheetId;
    assert.notEqual(cloneId, TEMPLATE_ID);
    assert.deepEqual(imported.cardName, {
      status: 'WRITTEN', folderName: 'テストカード', accountName: label
    });
    assert.equal(destinationB1(cloneId).getValue(), label);
    assert.equal(destinationB1(TEMPLATE_ID).getValue(), '○○カード');
    const b1Writes = gas.stubs.getWriteLog().filter((entry) =>
      entry.kind === 'values.update' && entry.spreadsheetId === cloneId);
    assert.equal(b1Writes.length, 1, 'B1 以外にも書いている');
    assert.ok(String(b1Writes[0].a1).indexOf('!B1') >= 0);
    assert.equal(b1Writes[0].valueInputOption, 'RAW');
    assert.equal(b1Writes[0].numRows, 1);
    assert.equal(b1Writes[0].numColumns, 1);
    const writtenImport = captureImport(imported);

    const unmapped = buildImportWorld();
    addCardFile(unmapped, 'テストカード', 'fcs-import-file-1');
    const untouched = importFolder('テストカード');
    assert.equal(untouched.cardName.status, 'NO_CSV');
    const untouchedImport = captureImport(untouched);
    assert.deepEqual(writtenImport.snapshot, untouchedImport.snapshot,
      'B1 以外のセル・タブが対応の無い記帳と違う');
    assert.equal(writtenImport.done, untouchedImport.done);
    assert.equal(writtenImport.total, untouchedImport.total);
    assert.equal(writtenImport.stoppedBy, untouchedImport.stoppedBy);
  });

  // ================= fcs 12 =================
  test('fcs 12: フォルダ名はカード名だけ、対応は組の名前。同名の勘定科目と両方なら AMBIGUOUS_NAME、既にあれば FOLDER_EXISTS', () => {
    buildWorld();
    gas.stubs.createFolder('fcs-ph', {name: '○○カード', parentId: SOURCE});
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: [
        {kind: 'PARTNER', name: '見本カード'},
        {kind: 'ITEM', name: '見本備品'}
      ],
      mappings: {}, version: 1
    })], {width: 12});
    const labelSample = PARENT + SEP + '見本カード';
    const labelItem = PARENT + SEP + '見本備品';
    const names = [labelSample, labelItem];
    const p = preview(names, 1);
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.deepEqual(p.items.map((item) => [
      item.accountName, item.newFolderName, item.action, item.folderName
    ]), [
      [labelSample, '見本カード', 'RENAME', '○○カード'],
      [labelItem, '見本備品', 'CREATE', null]
    ]);
    assert.equal(p.renameCount, 1);
    assert.equal(p.createCount, 1);
    const result = runFolders(names, 1, p.token);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.items.map((item) => [
      item.accountName, item.newFolderName, item.status
    ]), [
      [labelSample, '見本カード', 'DONE'],
      [labelItem, '見本備品', 'DONE']
    ]);
    const namesAfter = sourceFolderNames();
    assert.ok(namesAfter.indexOf('見本カード') >= 0);
    assert.ok(namesAfter.indexOf('見本備品') >= 0);
    assert.equal(namesAfter.indexOf(labelSample), -1, '組の名前のフォルダを作った');
    assert.equal(namesAfter.indexOf(labelItem), -1, '組の名前のフォルダを作った');
    const row = tableRowObject(2);
    assert.equal(row.version, 2);
    assert.deepEqual(row.mappings, {
      '見本カード': labelSample, '見本備品': labelItem
    });

    buildWorld();
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT.concat(['見本カード']),
      candidates: CANDIDATES.concat(['見本カード']),
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {}, version: 1
    })], {width: 12});
    const ambiguous = preview(['見本カード', labelSample], 1);
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.code, 'NOTHING_TO_DO');
    assert.deepEqual(ambiguous.detail.items.map((item) => [
      item.accountName, item.action, item.reason
    ]), [
      ['見本カード', 'SKIP', 'AMBIGUOUS_NAME'],
      [labelSample, 'SKIP', 'AMBIGUOUS_NAME']
    ]);

    buildWorld();
    gas.stubs.createFolder('fcs-existing', {name: '見本カード', parentId: SOURCE});
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {}, version: 1
    })], {width: 12});
    const exists = preview([labelSample], 1);
    assert.equal(exists.ok, false);
    assert.equal(exists.code, 'NOTHING_TO_DO');
    assert.equal(exists.detail.items[0].action, 'SKIP');
    assert.equal(exists.detail.items[0].reason, 'FOLDER_EXISTS');
  });

  // ================= fcs 13 =================
  test('fcs 13: token は newFolderName の違いで変わり、下見の間に種類・名前を変えたら版で STALE', () => {
    buildWorld();
    gas.stubs.createFolder('fcs-ph', {name: '○○カード', parentId: SOURCE});
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {}, version: 1
    })], {width: 12});
    const label = PARENT + SEP + '見本カード';
    const p = preview([label], 1);
    assert.equal(p.ok, true, JSON.stringify(p));

    const customer = call('getCustomerById', [CUSTOMER_ID]);
    const row1 = call('freeeCardNamesRowFor_', [CUSTOMER_ID]);
    const row2 = plain(row1);
    row2.subCards[0].name = '別カード';
    const plan1 = call('freeeCardFoldersPlan_', [customer, row1, [label]]);
    const plan2 = call('freeeCardFoldersPlan_', [customer, row2, [label]]);
    assert.notEqual(plan1.token, plan2.token, 'newFolderName が token に入っていない');

    const changed = saveSubCards([{kind: 'ITEM', name: '別カード'}], 1);
    assert.equal(changed.ok, true, JSON.stringify(changed));
    assert.equal(changed.version, 2);
    const stale = runFolders([label], 1, p.token);
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE');
    assert.equal(gas.stubs.getFolder('fcs-ph').name, '○○カード', 'フォルダを改名している');
    assert.equal(sourceFolderNames().indexOf('別カード'), -1);
  });

  // ================= fcs 14 =================
  test('fcs 14: ほかの顧客の行と A1〜K1 は変わらず、登録・フォルダの用意・B1 の失敗の後もログに名前を出さない（S10・S11）', () => {
    const world = buildWorld();
    gas.stubs.createFolder('fcs-ph', {name: '○○カード', parentId: SOURCE});
    const other = tableRow({
      customerId: 'K9002', accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES,
      mappings: {}, version: 1
    });
    const target = tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES, mappings: {}, version: 1
    });
    seedTable([other, target], {width: 11});
    const beforeHeaders = plain(tableSheet().getRange(1, 1, 1, 11).getValues()[0]);
    const beforeOther = plain(tableSheet().getRange(2, 1, 1, 11).getValues()[0]);
    const labelSample = PARENT + SEP + '見本カード';
    const labelItem = PARENT + SEP + '見本備品';

    const added = saveSubCards([
      {kind: 'PARTNER', name: '見本カード'},
      {kind: 'ITEM', name: '見本備品'}
    ], 1);
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(gas.stubs.getLogs().length, 0, '登録でログを出している');
    assert.deepEqual(plain(tableSheet().getRange(1, 1, 1, 11).getValues()[0]),
      beforeHeaders, 'A1〜K1 が変わった');
    assert.deepEqual(plain(tableSheet().getRange(2, 1, 1, 11).getValues()[0]),
      beforeOther, 'ほかの顧客の行が変わった');
    assert.equal(tableSheet().getRange(2, 12).getValue(), '', 'ほかの顧客の L が空でない');
    assert.equal(tableSheet().getRange(1, 12).getValue(), SUB_HEADER);
    assert.equal(tableSheet().getRange(3, 1).getValue(), CUSTOMER_ID);

    const p = preview([labelSample, labelItem], 2);
    assert.equal(p.ok, true, JSON.stringify(p));
    const prepared = runFolders([labelSample, labelItem], 2, p.token);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    assert.deepEqual(prepared.items.map((item) => [
      item.accountName, item.newFolderName, item.status
    ]), [
      [labelSample, '見本カード', 'DONE'],
      [labelItem, '見本備品', 'DONE']
    ]);
    assert.equal(gas.stubs.getFolder('fcs-ph').name, '見本カード', 'フォルダが改名されていない');
    assert.deepEqual(plain(tableSheet().getRange(1, 1, 1, 11).getValues()[0]),
      beforeHeaders, 'フォルダの用意の後で A1〜K1 が変わった');
    assert.deepEqual(plain(tableSheet().getRange(2, 1, 1, 11).getValues()[0]),
      beforeOther, 'フォルダの用意の後でほかの顧客の行が変わった');

    const customer = call('getCustomerById', [CUSTOMER_ID]);
    gas.stubs.createSpreadsheet('fcs-b1-fail', {
      sheets: [{name: INPUT_SHEET, values: [['', '○○カード']]}]
    });
    const realUpdate = gas.context.Sheets.Spreadsheets.Values.update;
    gas.context.Sheets.Spreadsheets.Values.update = function(body, spreadsheetId, a1, options) {
      if (String(spreadsheetId) === 'fcs-b1-fail') {
        throw new Error('fcs-b1-write-failure');
      }
      return realUpdate.call(this, body, spreadsheetId, a1, options);
    };
    let writeResult;
    try {
      writeResult = call('freeeCardWriteCardName_',
        [customer, 'fcs-b1-fail', '見本カード']);
    } finally {
      gas.context.Sheets.Spreadsheets.Values.update = realUpdate;
    }
    assert.equal(writeResult.status, 'FAILED');
    const logs = gas.stubs.getLogs().join('\n');
    assert.ok(logs.indexOf('FREEE_CARD_NAME_WRITE_FAILED') >= 0, 'B1 の失敗のログが無い');
    ['見本カード', '見本備品', labelSample, labelItem, '架空カードA',
      'テストカード'].forEach((name) => {
      assert.equal(logs.indexOf(name), -1, 'ログに名前が出ている: ' + name);
    });

    const opened = start();
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.version, 3);
    assert.deepEqual(opened.subCards.map((card) => card.label), [labelSample, labelItem]);
  });

  // ================= fcs 15 =================
  test('fcs 15: 未払金の無い CSV でも減らすことはでき、足すこと・種類を変えることは SUB_NO_PARENT', () => {
    buildWorld();
    seedTable([tableRow({
      accountNames: ACCOUNTS,
      candidates: CANDIDATES,
      subCards: [
        {kind: 'PARTNER', name: '見本カード'},
        {kind: 'ITEM', name: '見本備品'}
      ],
      mappings: {}, version: 1
    })], {width: 12});
    const opened = start();
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.subParentAvailable, false);
    assert.equal(opened.subCards.length, 2);

    const reduced = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1);
    assert.equal(reduced.ok, true, JSON.stringify(reduced));
    assert.equal(reduced.version, 2);
    assert.equal(reduced.subCardCount, 1);
    assert.deepEqual(JSON.parse(tableRowValues(2)[11]),
      [{kind: 'PARTNER', name: '見本カード'}]);

    const added = saveSubCards([
      {kind: 'PARTNER', name: '見本カード'},
      {kind: 'ITEM', name: '見本備品'}
    ], 2);
    assert.equal(added.ok, false);
    assert.equal(added.code, 'SUB_NO_PARENT');

    const changedKind = saveSubCards([{kind: 'ITEM', name: '見本カード'}], 2);
    assert.equal(changedKind.ok, false);
    assert.equal(changedKind.code, 'SUB_NO_PARENT');
    assert.equal(tableRowValues(2)[10], 2, 'SUB_NO_PARENT で版が進んでいる');

    const same = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 2);
    assert.equal(same.ok, true, JSON.stringify(same));
    assert.equal(same.changed, false);

    const removedAll = saveSubCards([], 2);
    assert.equal(removedAll.ok, true, JSON.stringify(removedAll));
    assert.equal(removedAll.version, 3);
    assert.equal(removedAll.subCardCount, 0);
  });

  // ================= fcs 16 =================
  test('fcs 16: 読み返しの L 列だけが違えば WRITE_VERIFY_FAILED', () => {
    buildWorld();
    seedTable([tableRow({mappings: {}, version: 1})], {width: 11});
    const real = gas.context.Sheets.Spreadsheets.Values.batchGet;
    gas.context.Sheets.Spreadsheets.Values.batchGet = function(spreadsheetId, request) {
      const response = real.call(this, spreadsheetId, request);
      const ranges = (request && request.ranges) || [];
      if (String(spreadsheetId) === MASTER &&
          ranges.some((range) => String(range).indexOf('!A2:L2') >= 0) &&
          response && response.valueRanges && response.valueRanges[1] &&
          response.valueRanges[1].values && response.valueRanges[1].values[0]) {
        response.valueRanges[1].values[0][11] =
          JSON.stringify([{kind: 'ITEM', name: '別カード'}]);
      }
      return response;
    };
    let result;
    try {
      result = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1);
    } finally {
      gas.context.Sheets.Spreadsheets.Values.batchGet = real;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'WRITE_VERIFY_FAILED');
    const audits = auditOf('FREEE_CARD_SUB');
    const failed = audits.filter((row) => String(row[11]) === 'WEBAPP_FAILED');
    assert.equal(failed.length, 1, '失敗の監査が 1 件でない');
  });

  // ================= fcs 17 =================
  test('fcs 17: L1 の見出しは書けて行の書込が失敗しても、もう一度の登録で正しくなり見出しは 1 つ', () => {
    buildWorld();
    seedTable([tableRow({mappings: {}, version: 1})], {width: 11});
    let failed = false;
    const realUpdate = gas.context.Sheets.Spreadsheets.Values.update;
    gas.context.Sheets.Spreadsheets.Values.update = function(body, spreadsheetId, a1, options) {
      if (!failed && String(spreadsheetId) === MASTER &&
          String(a1).indexOf('!A2:L2') >= 0) {
        failed = true;
        const error = new Error('fcs-row-write-failure');
        error.code = 503;
        throw error;
      }
      return realUpdate.call(this, body, spreadsheetId, a1, options);
    };
    let first;
    try {
      first = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1);
    } finally {
      gas.context.Sheets.Spreadsheets.Values.update = realUpdate;
    }
    assert.equal(first.ok, false);
    assert.equal(first.code, 'WRITE_VERIFY_FAILED');
    assert.equal(tableSheet().getRange(1, 12).getValue(), SUB_HEADER,
      'L1 の見出しが書けていない');
    assert.equal(tableSheet().getRange(2, 12).getValue(), '', '失敗したのに行の L が入っている');

    gas.stubs.resetWriteLog();
    const second = saveSubCards([{kind: 'PARTNER', name: '見本カード'}], 1);
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.version, 2);
    const l1Writes = gas.stubs.getWriteLog().filter((entry) =>
      String(entry.a1 || '').indexOf('!L1') >= 0);
    assert.equal(l1Writes.length, 0, 'L1 の見出しをまた書いている');
    const values = plain(tableSheet().getDataRange().getValues());
    assert.equal(values.length, 2, '見出しが 2 つある');
    assert.equal(values[0][11], SUB_HEADER);
    assert.deepEqual(JSON.parse(values[1][11]), [{kind: 'PARTNER', name: '見本カード'}]);
    assert.equal(values[1][10], 2);
  });

  // ================= fcs 18 =================
  test('fcs 18: 前の版が A〜K だけを書いた後でも補助のカードが読める', () => {
    buildWorld();
    const label = PARENT + SEP + '見本カード';
    seedTable([tableRow({
      mappings: {}, version: 1,
      subCards: [{kind: 'PARTNER', name: '見本カード'}]
    })], {width: 12});
    const beforeL = tableSheet().getRange(2, 12).getValue();
    tableSheet().getRange(2, 1, 1, 11).setValues([[
      CUSTOMER_ID, JSON.stringify(ACCOUNTS_PARENT), JSON.stringify(CANDIDATES),
      JSON.stringify({'テストカード': label}), '勘定科目.csv', 'a'.repeat(64),
      '2026-01-01T00:00:00+09:00', 'old@example.com',
      '2026-01-02T00:00:00+09:00', 'old@example.com', 2
    ]]);
    assert.equal(tableSheet().getRange(2, 12).getValue(), beforeL, 'L が変わった');

    const opened = start();
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.version, 2);
    assert.deepEqual(opened.subCards, [{
      kind: 'PARTNER', name: '見本カード', label: label, folderName: 'テストカード'
    }]);
    assert.deepEqual(opened.candidates, CANDIDATES.concat([label]));
  });

  // ================= fcs 19 =================
  test('fcs 19: 未払金／で始まる名前は NAME_HAS_PARENT で書かず、途中の ／・未払金カードは登録できる', () => {
    buildWorld();
    seedTable([tableRow({
      accountNames: ACCOUNTS_PARENT, candidates: CANDIDATES, mappings: {}, version: 1
    })], {width: 12});
    const before = tableSnapshot();
    const auditBefore = auditRows().length;
    gas.stubs.resetWriteLog();
    [
      PARENT + SEP + '見本カード',
      ' ' + PARENT + SEP + '見本カード',
      '　' + PARENT + SEP + '見本カード　',
      PARENT + '/' + '見本カード',
      ' ' + PARENT + '/' + '見本カード'
    ].forEach((name) => {
      const result = saveSubCards([{kind: 'PARTNER', name: name}], 1);
      assert.equal(result.ok, false, name);
      assert.equal(result.code, 'SUB_INVALID', name);
      assert.equal(result.detail.reason, 'NAME_HAS_PARENT', name);
      assert.equal(result.detail.index, 0, name);
    });
    assert.equal(gas.stubs.getWriteLog().length, 0, 'NAME_HAS_PARENT で書いている');
    assert.equal(auditRows().length, auditBefore, 'NAME_HAS_PARENT で監査を書いている');
    assert.deepEqual(tableSnapshot(), before);

    const middle = saveSubCards([{kind: 'PARTNER', name: '見本／カード'}], 1);
    assert.equal(middle.ok, true, JSON.stringify(middle));
    assert.equal(middle.version, 2);
    const plainCard = saveSubCards([
      {kind: 'PARTNER', name: '見本／カード'},
      {kind: 'PARTNER', name: PARENT + 'カード'}
    ], 2);
    assert.equal(plainCard.ok, true, JSON.stringify(plainCard));
    assert.equal(plainCard.version, 3);
    assert.deepEqual(JSON.parse(tableRowValues(2)[11]), [
      {kind: 'PARTNER', name: '見本／カード'},
      {kind: 'PARTNER', name: PARENT + 'カード'}
    ]);
  });

  // ================= fcs 20 =================
  test('fcs 20: 未払金の無い CSV でも、対応で使っているカードは SUB_IN_USE で外せない', () => {
    buildWorld();
    const label = PARENT + SEP + '見本カード';
    seedTable([tableRow({
      accountNames: ACCOUNTS, candidates: CANDIDATES,
      subCards: [{kind: 'PARTNER', name: '見本カード'}],
      mappings: {'テストカード': label}, version: 1
    })], {width: 12});
    const before = tableSnapshot();
    const auditBefore = auditRows().length;
    gas.stubs.resetWriteLog();

    const blocked = saveSubCards([], 1);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'SUB_IN_USE');
    assert.deepEqual(blocked.detail, {name: label, folderName: 'テストカード'});
    assert.equal(gas.stubs.getWriteLog().length, 0, '使用中なのに書いている');
    assert.equal(auditRows().length, auditBefore, '使用中なのに監査を書いている');
    assert.deepEqual(tableSnapshot(), before);
  });
};
