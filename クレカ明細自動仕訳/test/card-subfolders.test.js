'use strict';

/**
 * カードフォルダの中のフォルダを読む・「インポートシート」を読まない
 * （work/spec_card_subfolders.md 版 1.0 の csf 1〜23）。
 *
 * 値はすべて架空である。顧客 K9001・架空顧客・カードA・カードB・家族カード・
 * 架空ストアだけを使い、実在の顧客・カード・明細は使わない。
 */
const {browserWorld} = require('./kw26-ui-helpers');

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
  const REVIEWER = 'reviewer@example.com';
  const MASTER = 'csf-master';
  const CUSTOMER_ID = 'K9001';
  const CUSTOMER_NAME = '架空顧客';
  const ROOT = 'csf-root';
  const CARD_A = 'csf-card-a';
  const FAMILY = 'csf-family';
  const OLD = 'csf-old';
  const CARD_B = 'csf-card-b';
  const IMP_A = 'csf-imp-a';
  const IMP_ROOT = 'csf-imp-root';
  const DEST = 'csf-dest';
  const DEST_PARENT = 'csf-dest-parent';
  const HEADER_ROW = 4;
  const INPUT_SHEET = '入力用シート';
  const CSV_HEADER = '利用日,利用店名,金額,使用用途';
  const HOUR_AGO = () => new Date(Date.now() - 60 * 60 * 1000);

  function master() { return gas.stubs.getSpreadsheet(MASTER); }

  function partnerFormatRow() {
    const row = blank(34);
    Object.assign(row, {
      0: 'csf_family', 1: '架空カード系', 2: 'active', 3: 'TRUE', 4: '["csv"]',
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

  function createTemplate(id) {    const values = Array.from({length: HEADER_ROW + 4}, () => blank(10));
    values[HEADER_ROW - 1] = ['', '利用日', 'freee取引先名', '摘要', '金額', 'メモ',
      '内部ID', '税区分', '勘定科目', '消費税'];
    return gas.stubs.createSpreadsheet(id, {
      name: CUSTOMER_NAME + '_雛形',
      sheets: [
        {name: INPUT_SHEET, values, maxRows: HEADER_ROW + 8, maxColumns: 10},
        {name: '取引先一覧', values: [['元店名', '取引先名'], ['既知店', '株式会社既知店']]}
      ]
    });
  }

  function configureRuntime() {
    gas.stubs.createSpreadsheet('csf-txidx', {sheets: []});
    gas.stubs.createSpreadsheet('csf-snap', {sheets: []});
    gas.stubs.createFolder('csf-corpus', {fileIds: []});
    gas.evaluate("SETTINGS.EXECUTION_TIMEOUT_SECONDS=300;" +
      "SETTINGS.SAFETY_MARGIN_SECONDS=60;" +
      "SETTINGS.TX_INDEX_SPREADSHEET_ID='csf-txidx';" +
      "SETTINGS.SNAPSHOT_SPREADSHEET_ID='csf-snap';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='csf-corpus';" +
      "SETTINGS.PARALLEL_WORK_FOLDER_ID='';" +
      'SETTINGS.FAULT_INJECTION=null;');
  }

  function putCsv(folder, id, name, rows, header) {
    const body = rows || ['2025/12/10,架空ストア,1000,仕入れ'];
    const content = [header || CSV_HEADER].concat(body).join('\n') + '\n';
    gas.stubs.createFile(id, {
      name: name,
      bytes: Buffer.from(content, 'utf8'),
      contentType: 'text/csv',
      lastUpdated: HOUR_AGO(),
      createdTime: '2026-06-01T00:00:00Z'
    });
    folder.fileIds.push(id);
    return id;
  }

  /**
   * 根／カードA／（a1）／家族カード／（f1）／旧／（f2）／インポートシート／（x1）
   * 根／カードB／（b1）
   * 根／インポートシート／（x2）
   * 根／（root1）
   */
  function buildWorld(options = {}) {
    const opts = options || {};
    gas.stubs.reset();
    gas.stubs.createSpreadsheet(MASTER, {sheets: [{name: '仮', values: [['x']]}]});
    gas.stubs.setActiveSpreadsheet(MASTER);
    call('setMasterSpreadsheetId', [MASTER]);
    call('provisionMasterSheets');
    gas.stubs.setSpreadsheetOwner(MASTER, OWNER);
    gas.stubs.setActiveUser(OWNER);
    configureRuntime();
    master().getSheetByName('カード形式マスター').appendRow(partnerFormatRow());
    createTemplate(DEST);
    const destinationParent = gas.stubs.createFolder(DEST_PARENT,
      {name: '架空転記先', fileIds: [DEST], subFolderIds: []});
    if (opts.knownMerchant) {
      master().getSheetByName('共通取引先辞書').appendRow(knownMerchantRow());
    }
    call('registerTestCustomer', [{
      customerId: CUSTOMER_ID,
      customerName: CUSTOMER_NAME,
      active: true,
      sourceFolderId: ROOT,
      destinationSpreadsheetId: DEST,
      destinationSheetName: INPUT_SHEET,
      partnerListSheetName: '取引先一覧',
      columns: {B: 2, F: 3, I: 4, K: 5, M: 6, txId: 7, G: 8},
      headerRow: HEADER_ROW,
      dataStartRow: HEADER_ROW + 1,
      rowScanLastColumn: 10,
      rowScanExcludedColumns: [8, 9, 10],
      reviewers: REVIEWER,
      admins: OWNER,
      customerCategory: 'CORPORATE'
    }]);
    const root = gas.stubs.createFolder(ROOT, {name: '架空明細', subFolderIds: []});
    const cardA = gas.stubs.createFolder(CARD_A, {name: 'カードA', parentId: ROOT, fileIds: []});
    const family = gas.stubs.createFolder(FAMILY,
      {name: '家族カード', parentId: CARD_A, fileIds: []});
    const old = gas.stubs.createFolder(OLD, {name: '旧', parentId: FAMILY, fileIds: []});
    const impA = gas.stubs.createFolder(IMP_A,
      {name: 'インポートシート', parentId: CARD_A, fileIds: []});
    const cardB = gas.stubs.createFolder(CARD_B, {name: 'カードB', parentId: ROOT, fileIds: []});
    const impRoot = gas.stubs.createFolder(IMP_ROOT,
      {name: 'インポートシート', parentId: ROOT, fileIds: []});
    const files = {};
    const rows = opts.rows || undefined;
    const rowsByFile = opts.rowsByFile || {};
    const rowFor = (key) => rowsByFile[key] || rows;
    if (opts.withFiles !== false) {
      files.a1 = putCsv(cardA, 'csf-f-a1', '架空カードA202601_a1.csv', rowFor('a1'));
      files.f1 = putCsv(family, 'csf-f-f1', '架空カードA202601_f1.csv', rowFor('f1'));
      files.f2 = putCsv(old, 'csf-f-f2', '架空カードA202601_f2.csv', rowFor('f2'));
      files.x1 = putCsv(impA, 'csf-f-x1', '架空カードA202601_x1.csv', rowFor('x1'));
      files.b1 = putCsv(cardB, 'csf-f-b1', '架空カードB202601_b1.csv', rowFor('b1'));
      files.x2 = putCsv(impRoot, 'csf-f-x2', '架空カードB202601_x2.csv', rowFor('x2'));
      files.root1 = putCsv(root, 'csf-f-root', '架空顧客202601_root.csv', rowFor('root1'));
    }
    gas.stubs.setActiveUser(REVIEWER);
    gas.stubs.resetWriteLog();
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    return {
      customer: call('getCustomerById', [CUSTOMER_ID]),
      customerId: CUSTOMER_ID,
      root, cardA, family, old, impA, cardB, impRoot, destinationParent, files
    };
  }

  function knownMerchantRow() {
    const row = blank(18);
    Object.assign(row, {
      0: 'DICT_csf_known', 1: '既知店', 2: '既知店', 3: '株式会社既知店',
      4: 'exact_original', 5: 1, 9: 'TRUE', 10: OWNER,
      12: '2026-01-01T00:00:00+09:00', 13: 1, 14: 'TRUE', 15: 'FALSE'
    });
    return row;
  }

  function folderHandle(id) {
    return gas.context.DriveApp.getFolderById(id);
  }

  function setIndexState(fileId, state, overrides = {}) {
    const row = blank(13);
    Object.assign(row, {
      0: fileId, 1: CUSTOMER_ID, 2: overrides.name || '架空明細.csv', 3: state,
      4: overrides.binaryHash || 'h'.repeat(64), 6: '3',
      7: overrides.revision || 'rev-1', 8: overrides.modifiedTime || '',
      10: '2026-06-01T00:00:00+09:00', 11: '2026-06-01T00:00:00+09:00'
    });
    master().getSheetByName('恒久ファイルインデックス').appendRow(row);
  }

  function indexFileIds() {
    return master().getSheetByName('恒久ファイルインデックス').getDataRange().getValues()
      .map((row) => String(row[0] || ''))
      .filter((value) => value !== '' && value !== 'ファイルID');
  }

  function seedProcessLog(fileId, name, state) {
    gas.call('createOrUpdateProcessLog', ['RUN_csf', call('getCustomerById', [CUSTOMER_ID]),
      {fileId, name, state, contentHash: 'csf-content-hash'}]);
  }

  function importCard(cardId) {
    return call('webAppRunImport', [CUSTOMER_ID, cardId, {}]);
  }

  function importOutcomes(result) {
    return (result.fileResults || []).map((item) => [item.fileId, item.outcome]);
  }

  function registerUnknown(fileId, fileName) {
    gas.call('registerReview', [{reviewType: 'FORMAT_UNKNOWN', customerId: CUSTOMER_ID,
      customerName: CUSTOMER_NAME, fileId, fileNameOriginal: fileName}]);
  }

  // ---- §2 名前 -----------------------------------------------------------

  test('csf 1: 読まない名前は NFKC・空白を除いた全体の一致だけで決める', () => {
    const fn = (name) => gas.call('isIgnoredSourceFolderName_', [name]);
    ['インポートシート', 'ｲﾝﾎﾟｰﾄｼｰﾄ', '　インポート シート '].forEach((name) => {
      assert.equal(fn(name), true, JSON.stringify(name));
    });
    ['インポートシート2', 'インポートシート（旧）', 'インポート', '家族カード', '',
      null, 123].forEach((name) => {
      assert.equal(fn(name), false, JSON.stringify(name));
    });
    assert.equal(gas.call('sourceFolderNameKey_', [null]), '');
    assert.equal(gas.call('sourceFolderNameKey_', [undefined]), '');
    assert.equal(gas.call('sourceFolderNameKey_', ['　家 族　カード ']), '家族カード');
  });

  // ---- §3 走査 -----------------------------------------------------------

  test('csf 2: 走査の folderName は根の直下のカードフォルダの名前になる', () => {
    const world = buildWorld();
    const candidates = call('scanUnprocessedFiles', [CUSTOMER_ID]);
    const byId = {};
    candidates.forEach((candidate) => { byId[candidate.fileId] = candidate; });
    assert.equal(byId[world.files.a1].folderName, 'カードA');
    assert.equal(byId[world.files.f1].folderName, 'カードA');
    assert.equal(byId[world.files.f2].folderName, 'カードA');
    assert.equal(byId[world.files.b1].folderName, 'カードB');
    assert.equal(byId[world.files.root1].folderName, null);
  });

  test('csf 3: インポートシートの中は候補に入らず、名前が違えば入る', () => {
    const world = buildWorld();
    const almost = gas.stubs.createFolder('csf-almost',
      {name: 'インポートシート2', parentId: ROOT, fileIds: []});
    const almostFile = putCsv(almost, 'csf-f-almost', '架空カードA202601_almost.csv');
    const ids = call('scanUnprocessedFiles', [CUSTOMER_ID]).map((candidate) => candidate.fileId);
    assert.equal(ids.indexOf(world.files.x1), -1);
    assert.equal(ids.indexOf(world.files.x2), -1);
    assert.ok(ids.indexOf(almostFile) >= 0);
    assert.ok(ids.indexOf(world.files.f1) >= 0);
  });

  test('csf 4: 再走査のメタ情報はインポートシートの中も返す', () => {
    const world = buildWorld();
    const meta = plain(call('getFileMetadataBatch',
      [[world.files.x1, world.files.x2, world.files.f1], {folderIds: [ROOT]}]));
    assert.deepEqual(Object.keys(meta).sort(),
      [world.files.f1, world.files.x1, world.files.x2].sort());
    assert.equal(meta[world.files.x1].name, '架空カードA202601_x1.csv');
  });

  test('csf 5: options 無しと skipIgnoredFolders が true でないときは今までどおり全部たどる', () => {
    const world = buildWorld();
    const ids = (options) => {
      const args = options === undefined ? [ROOT] : [ROOT, options];
      return call('listFilesRecursively_', args).map((file) => String(file.id));
    };
    const withOptions = ids({skipIgnoredFolders: true});
    assert.equal(withOptions.indexOf(world.files.x1), -1);
    assert.equal(withOptions.indexOf(world.files.x2), -1);
    [null, {}, {'skipIgnoredFolders': 'true'}, {skipIgnoredFolders: 1}].forEach((options) => {
      const all = ids(options);
      assert.ok(all.indexOf(world.files.x1) >= 0, JSON.stringify(options));
      assert.ok(all.indexOf(world.files.x2) >= 0, JSON.stringify(options));
    });
    const withoutOptions = ids(undefined);
    assert.ok(withoutOptions.indexOf(world.files.x1) >= 0);
    assert.ok(withoutOptions.indexOf(world.files.x2) >= 0);
  });

  // ---- §4 画面 -----------------------------------------------------------

  test('csf 6: カードフォルダの一覧は中のフォルダをたどり、インポートシートを除く', () => {
    const world = buildWorld();
    const entries = gas.call('webAppCardFolderEntries_', [folderHandle(CARD_A)]);
    const rows = Array.from(entries).map((entry) =>
      [String(entry.file.getId()), entry.subFolderPath]);
    assert.deepEqual(rows, [
      [world.files.a1, null],
      [world.files.f1, '家族カード'],
      [world.files.f2, '家族カード / 旧']
    ]);
  });

  test('csf 7: 直下しか無いカードは今と同じ中身と順', () => {
    const world = buildWorld();
    // スタブの順（作った順）を、名前の昇順と変える。
    const extra = [
      putCsv(world.cardB, 'csf-f-b-z', 'z_架空カードB.csv'),
      putCsv(world.cardB, 'csf-f-b-a', 'a_架空カードB.csv'),
      putCsv(world.cardB, 'csf-f-b-m', 'm_架空カードB.csv')
    ];
    const folder = folderHandle(CARD_B);
    const viaNew = Array.from(gas.call('webAppCardFolderFiles_', [folder]))
      .map((file) => String(file.getId()));
    const viaOld = Array.from(gas.call('webAppIteratorToArray_', [folder.getFiles()]))
      .map((file) => String(file.getId()));
    const expected = [world.files.b1].concat(extra);
    assert.deepEqual(viaNew, expected);
    assert.deepEqual(viaNew, viaOld);
    assert.notDeepEqual(viaNew.slice().sort(), viaNew,
      'スタブの順は名前の昇順ではない');
  });

  test('csf 8: 輪でも終わり、同じファイルは 1 回だけ、深さ 8 までをたどる', () => {
    const world = buildWorld();
    // 輪：旧 の子に 家族カード を足す。同じファイルを 2 つのフォルダに置く。
    world.old.subFolderIds.push(FAMILY);
    world.old.fileIds.push(world.files.f1);
    let calls = 0;
    const LIMIT = 12;
    const wrapIterator = (iterator) => ({
      hasNext() { return iterator.hasNext(); },
      next() { return wrapFolder(iterator.next()); }
    });
    const wrapFolder = (folder) => ({
      getId: () => folder.getId(),
      getName: () => folder.getName(),
      getFiles() {
        calls += 1;
        if (calls > LIMIT) throw new Error('フォルダの呼び出しが上限を超えました');
        return wrapIterator(folder.getFiles());
      },
      getFolders() {
        calls += 1;
        if (calls > LIMIT) throw new Error('フォルダの呼び出しが上限を超えました');
        return wrapIterator(folder.getFolders());
      }
    });
    const entries = Array.from(gas.call('webAppCardFolderEntries_', [wrapFolder(folderHandle(CARD_A))]));
    const ids = entries.map((entry) => String(entry.file.getId()));
    assert.deepEqual(ids.slice().sort(),
      [world.files.a1, world.files.f1, world.files.f2].sort());
    assert.equal(ids.filter((id) => id === world.files.f1).length, 1);
    assert.ok(calls <= LIMIT);

    // 深さ：カードフォルダ＝0。8 段目のファイルは出て、9 段目は出ない。
    const deep = buildWorld();
    let parent = deep.cardA;
    for (let depth = 1; depth <= 9; depth += 1) {
      parent = gas.stubs.createFolder('csf-depth-' + depth,
        {name: '深さ' + depth, parentId: parent.id, fileIds: []});
      if (depth === 8 || depth === 9) {
        putCsv(parent, 'csf-f-depth-' + depth, '架空カードA202601_depth' + depth + '.csv');
      }
    }
    const deepIds = Array.from(gas.call('webAppCardFolderFiles_', [folderHandle(CARD_A)]))
      .map((file) => String(file.getId()));
    assert.ok(deepIds.indexOf('csf-f-depth-8') >= 0, '8 段目のファイルは出る');
    assert.equal(deepIds.indexOf('csf-f-depth-9'), -1, '9 段目のファイルは出ない');
  });

  test('csf 9: カードの一覧にインポートシートが出ず、カードの順は今のまま', () => {
    const world = buildWorld();
    const listed = call('webAppListFolder', [CUSTOMER_ID, '']);
    assert.equal(listed.kind, 'FOLDERS');
    assert.deepEqual(listed.folders.map((folder) => folder.folderName), ['カードA', 'カードB']);
    assert.equal(listed.folders.some((folder) => folder.folderName === 'インポートシート'), false);
    assert.deepEqual(listed.folders.map((folder) => folder.folderId), [CARD_A, CARD_B]);
  });

  test('csf 10: ファイルの一覧は中のフォルダの名前を添え、別のカードを混ぜない', () => {
    const world = buildWorld();
    const cardA = call('webAppListFolder', [CUSTOMER_ID, CARD_A]);
    assert.equal(cardA.kind, 'FILES');
    assert.deepEqual(cardA.files.map((file) => [file.fileId, file.subFolderPath]), [
      [world.files.a1, null],
      [world.files.f1, '家族カード'],
      [world.files.f2, '家族カード / 旧']
    ]);
    assert.equal(cardA.files.some((file) => file.fileId === world.files.x1), false);
    const cardB = call('webAppListFolder', [CUSTOMER_ID, CARD_B]);
    assert.deepEqual(cardB.files.map((file) => [file.fileId, file.subFolderPath]),
      [[world.files.b1, null]]);
  });

  test('csf 11: インポートシートの ID は一覧でも記帳でも直下に無いのと同じ例外', () => {
    const world = buildWorld();
    const message = '選択されたフォルダはこの顧客の直下にありません。';
    const listError = caught(() => gas.call('webAppListFolder', [CUSTOMER_ID, IMP_ROOT]));
    assert.equal(listError.name, 'AuthorizationError');
    assert.equal(listError.message, message);
    const importError = caught(() => gas.call('webAppRunImport', [CUSTOMER_ID, IMP_ROOT, {}]));
    assert.equal(importError.name, 'AuthorizationError');
    assert.equal(importError.message, message);
    // ファイルごとの操作も、インポートシートの ID をフォルダに渡すと止まる。
    const perFileError = caught(() => gas.call('webAppRecheckCustomerFixFile',
      [CUSTOMER_ID, IMP_ROOT, world.files.x2]));
    assert.equal(perFileError.name, 'AuthorizationError');
    assert.equal(perFileError.message, message);
    assert.deepEqual(gas.stubs.getWriteLog(), []);
    assert.deepEqual(indexFileIds(), []);
    const driveWrites = gas.stubs.getDriveOps()
      .filter((item) => ['renameFile', 'copyFile', 'createFolder', 'createFile']
        .indexOf(item.op) >= 0);
    assert.deepEqual(driveWrites, [], 'Drive への書込が 0');
  });

  test('csf 12: カードAの記帳は中のフォルダのファイルを取り込み、インポートシートを取らず、B1 はカードA', () => {
    const world = buildWorld({knownMerchant: true, rowsByFile: {
      a1: ['2025/12/10,既知店,1000,仕入れ'],
      f1: ['2025/12/11,既知店,1200,仕入れ'],
      f2: ['2025/12/12,既知店,1400,仕入れ']
    }});
    seedFreeeCards({'カードA': 'カードA科目', '家族カード': '家族カード科目'});
    const result = importCard(CARD_A);
    const outcomes = importOutcomes(result);
    assert.deepEqual(outcomes.map((item) => item[0]).sort(),
      [world.files.a1, world.files.f1, world.files.f2].sort(), JSON.stringify(outcomes));
    outcomes.forEach((item) => assert.equal(item[1], 'WRITTEN', JSON.stringify(outcomes)));
    assert.equal(indexFileIds().indexOf(world.files.x1), -1);
    assert.equal(indexFileIds().indexOf(world.files.x2), -1);
    assert.deepEqual(plain(result.cardName), {status: 'WRITTEN', folderName: 'カードA',
      accountName: 'カードA科目'});
    const b1 = gas.stubs.getSpreadsheet(result.destinationSpreadsheetId)
      .getSheetByName(INPUT_SHEET).getRange(1, 2).getValue();
    assert.equal(b1, 'カードA科目');
    const rows = gas.stubs.getSpreadsheet(result.destinationSpreadsheetId)
      .getSheetByName(INPUT_SHEET).getDataRange().getValues().slice(HEADER_ROW)
      .filter((row) => String(row[1] || '') !== '');
    assert.equal(rows.length, 3, '親と家族カードの 3 行が同じ転記シートに入る');
  });

  test('csf 13: 直下にファイルが無く中のフォルダだけでも「ファイル無し」で戻らない', () => {
    const world = buildWorld({withFiles: false, knownMerchant: true});
    const f1 = putCsv(world.family, 'csf-f-f1', '架空カードA202601_f1.csv',
      ['2025/12/10,既知店,1000,仕入れ']);
    const result = importCard(CARD_A);
    assert.deepEqual(importOutcomes(result), [[f1, 'WRITTEN']]);
    assert.equal(result.done, 1, JSON.stringify(result));
  });

  test('csf 14: 中のフォルダの新しいファイルはカードAの待ちに数え、カードBでは数えない', () => {
    const world = buildWorld();
    gas.stubs.getFile(world.files.f1).lastUpdated = new Date(Date.now() - 60 * 1000);
    const cardA = importCard(CARD_A);
    assert.equal(cardA.waitingFiles.count, 1, JSON.stringify(cardA.waitingFiles));
    const cardB = importCard(CARD_B);
    assert.ok(!cardB.waitingFiles, 'カードBの待ちにカードAのファイルは入らない');
  });

  test('csf 15: カードBの記帳でカードAの中のフォルダのファイルは取らない', () => {
    const world = buildWorld();
    const result = importCard(CARD_B);
    assert.deepEqual(importOutcomes(result).map((item) => item[0]), [world.files.b1]);
  });

  test('csf 16: 中のフォルダのファイルは形式診断へ進み、別のカードとインポートシートは止まる', () => {
    const world = buildWorld();
    gas.stubs.setActiveUser(OWNER);
    registerUnknown(world.files.f1, '架空カードA202601_f1.csv');
    registerUnknown(world.files.x1, '架空カードA202601_x1.csv');
    const explained = call('webAppExplainUnknownFile', [CUSTOMER_ID, CARD_A, world.files.f1]);
    assert.equal(explained.ok, true, JSON.stringify(explained));
    assert.equal(explained.fileId, world.files.f1);
    const wrongCard = caught(() => gas.call('webAppExplainUnknownFile',
      [CUSTOMER_ID, CARD_B, world.files.f1]));
    assert.equal(wrongCard.message, '選択されたファイルはこのフォルダにありません。');
    const ignored = caught(() => gas.call('webAppExplainUnknownFile',
      [CUSTOMER_ID, CARD_A, world.files.x1]));
    assert.equal(ignored.message, '選択されたファイルはこのフォルダにありません。');
  });

  test('csf 17: 中のフォルダのファイルも要修正の戻し・止まったファイルの復旧・再検査に使える', () => {
    const world = buildWorld();
    gas.stubs.setActiveUser(OWNER);
    seedProcessLog(world.files.f1, '架空カードA202601_f1.csv', 'CUSTOMER_FIX_REQUIRED');
    setIndexState(world.files.f1, 'CUSTOMER_FIX_REQUIRED',
      {name: '架空カードA202601_f1.csv', modifiedTime: HOUR_AGO().toISOString()});
    const recheck = call('webAppRecheckCustomerFixFile', [CUSTOMER_ID, CARD_A, world.files.f1]);
    assert.equal(recheck.ok, true, JSON.stringify(recheck));
    assert.equal(recheck.nextState, 'DISCOVERED');

    // 形式不明の要確認を立てる。ファイルが見つからないとき（NOT_FORMAT_UNKNOWN）と、
    // 見つかって再検査へ戻るとき（requeued）を分けて確かめる。
    registerUnknown(world.files.f1, '架空カードA202601_f1.csv');
    const openUnknowns = () => plain(call('openReviews',
      [{fileId: world.files.f1, reviewType: 'FORMAT_UNKNOWN'}]));
    assert.equal(openUnknowns().length, 1);
    const stateBefore = call('getFileState', [world.files.f1]);

    // カードB のフォルダからは、f1 は見つからない。要確認も状態も変えない。
    const wrongCard = call('webAppRequeueFormatFiles',
      [CUSTOMER_ID, CARD_B, [world.files.f1]]);
    assert.deepEqual(wrongCard.requeued, []);
    assert.deepEqual(wrongCard.skipped,
      [{fileId: world.files.f1, code: 'NOT_FORMAT_UNKNOWN'}], JSON.stringify(wrongCard));
    assert.equal(openUnknowns().length, 1, '要確認は開いたまま');
    assert.equal(call('getFileState', [world.files.f1]), stateBefore);

    // カードA のフォルダなら見つかり、再検査へ戻る（NOT_FORMAT_UNKNOWN ではない）。
    const requeue = call('webAppRequeueFormatFiles',
      [CUSTOMER_ID, CARD_A, [world.files.f1]]);
    assert.deepEqual(requeue.requeued.map((item) => item.fileId), [world.files.f1],
      JSON.stringify(requeue));
    assert.deepEqual(requeue.skipped, [], JSON.stringify(requeue));
    assert.equal(openUnknowns().length, 0);
    assert.equal(call('getFileState', [world.files.f1]), 'DISCOVERED');

    const failed = buildWorld();
    gas.stubs.setActiveUser(OWNER);
    seedProcessLog(failed.files.f1, '架空カードA202601_f1.csv', 'FAILED');
    setIndexState(failed.files.f1, 'FAILED',
      {name: '架空カードA202601_f1.csv', modifiedTime: HOUR_AGO().toISOString()});
    const recovered = call('webAppRecoverStuckFile', [CUSTOMER_ID, CARD_A, failed.files.f1]);
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.nextState, 'DISCOVERED');
  });

  test('csf 18: カードAの転記先の件数に中のフォルダの取引を数え、カードBには数えない', () => {
    const world = buildWorld();
    const destination = 'csf-destination-1';
    gas.stubs.createFile(destination, {name: CUSTOMER_NAME + '_20260102-0930'});
    world.destinationParent.fileIds.push(destination);
    const log = master().getSheetByName('クレカ取引ログ');
    const row = blank(49);
    Object.assign(row, {0: 'csf-tx-1', 3: CUSTOMER_ID, 4: world.files.f1, 9: 'COMMITTED',
      28: destination, 29: INPUT_SHEET, 41: 'TRUE'});
    log.appendRow(row);
    const cardA = call('webAppListDestinations', [CUSTOMER_ID, CARD_A]);
    assert.equal(cardA.destinations.length, 1);
    assert.deepEqual(cardA.destinations[0].fileIds, [world.files.f1]);
    assert.equal(cardA.destinations[0].transactionCount, 1);
    const cardB = call('webAppListDestinations', [CUSTOMER_ID, CARD_B]);
    assert.deepEqual(cardB.destinations, []);
  });

  // ---- §4.5 ---------------------------------------------------------------

  test('csf 19: 要確認のカード名は上へたどってカードフォルダの名前になり、根を越えない', () => {
    const world = buildWorld();
    const outside = gas.stubs.createFolder('csf-outside', {name: '架空の外', fileIds: []});
    const outsideFile = putCsv(outside, 'csf-f-out', '架空の外202601.csv');
    const names = plain(call('webAppCardFolderNamesByFileId_', [world.customer, [
      world.files.a1, world.files.f1, world.files.f2, world.files.b1,
      world.files.x1, world.files.x2, world.files.root1, outsideFile]]));
    assert.equal(names[world.files.a1], 'カードA');
    assert.equal(names[world.files.f1], 'カードA');
    assert.equal(names[world.files.f2], 'カードA');
    assert.equal(names[world.files.b1], 'カードB');
    assert.equal(names[world.files.x1], 'カードA',
      'カードフォルダの中の読まないフォルダは表示だけカード名になる');
    assert.equal(names[world.files.x2], null);
    assert.equal(names[world.files.root1], null);
    assert.equal(names[outsideFile], null);

    // 直下のファイルは今までどおり 1 回だけ親を引く。
    const drive = gas.context.DriveApp;
    const asked = [];
    withMocks({DriveApp: Object.assign({}, drive, {
      getFileById(id) { asked.push(String(id)); return drive.getFileById(id); }
    })}, () => gas.call('webAppCardFolderNamesByFileId_',
      [world.customer, [world.files.a1, world.files.b1]]));
    assert.deepEqual(asked.sort(), [world.files.a1, world.files.b1].sort());

    // 根そのものが輪の途中にあっても、根を越えて別のカード名を拾わない。
    const cyclic = buildWorld();
    const above = gas.stubs.createFolder('csf-above',
      {name: '架空の上', parentId: CARD_A, subFolderIds: [ROOT]});
    const names2 = plain(call('webAppCardFolderNamesByFileId_',
      [cyclic.customer, [cyclic.files.root1]]));
    assert.equal(names2[cyclic.files.root1], null);
  });

  // ---- §5 形式の登録と freee のカード名 -----------------------------------

  test('csf 20: 形式の履歴は中のフォルダのファイルの処理ログを数える', () => {
    const world = buildWorld();
    const log = master().getSheetByName('クレカ処理ログ');
    const row = blank(40);
    Object.assign(row, {0: 'RUN_csf', 1: '2026-06-01T00:00:00+09:00', 7: world.files.f1,
      8: '架空カードA202601_f1.csv', 14: 'csf_format_1'});
    log.appendRow(row);
    const history = plain(call('formatFolderHistory_',
      [folderHandle(CARD_A), world.files.a1, CUSTOMER_ID]));
    assert.equal(history.csf_format_1.count, 1);
    assert.equal(history.csf_format_1.reference.fileId, world.files.f1);
  });

  test('csf 21: freee のカード名の一覧にインポートシートが無く、保存済みの名前は孤児に出る', () => {
    buildWorld();
    gas.stubs.setActiveUser(OWNER);
    seedFreeeCards({'カードA': 'カードA科目', 'インポートシート': 'カードA科目'});
    const start = call('webAppFreeeCardNamesStart', [CUSTOMER_ID]);
    assert.deepEqual(start.folders.map((folder) => folder.folderName), ['カードA', 'カードB']);
    assert.deepEqual(start.orphans, [{folderName: 'インポートシート', accountName: 'カードA科目',
      valid: true}]);
  });

  test('csf 25: 形式の保存で読む兄弟は同じカードの中の形式不明だけ', () => {
    const world = buildWorld();
    gas.stubs.setActiveUser(OWNER);
    // 既存の形式（利用日・利用店名・金額・使用用途）と1語だけ違う見出しにして、
    // 形式不明のまま提案・試し読み・保存まで進める。
    const target = putCsv(world.cardA, 'csf-f-target', '架空カードA202601_target.csv',
      ['2025/12/10,架空ストア,1000,仕入れ', '2025/12/11,架空ストア,1200,仕入れ'],
      '利用日,店名,金額,使用用途');
    registerUnknown(target, '架空カードA202601_target.csv');
    registerUnknown(world.files.f1, '架空カードA202601_f1.csv');
    registerUnknown(world.files.b1, '架空カードB202601_b1.csv');

    const diagnosis = call('webAppExplainUnknownFile', [CUSTOMER_ID, CARD_A, target]);
    assert.equal(diagnosis.ok, true, JSON.stringify(diagnosis));
    const p = diagnosis.proposal;
    const answers = {baseFormatId: p.baseFormatId, formatId: p.formatId,
      formatName: p.formatName, sheetName: p.sheetName, headerRow: p.headerRow,
      dataStartRow: p.dataStartRow,
      columns: {date: p.columns.date.column, merchant: p.columns.merchant.column,
        amount: p.columns.amount.column, purpose: p.columns.purpose.column,
        amountFallback: p.columns.amountFallback.column},
      acknowledgements: {customerSide: false, amountChoice: true}};
    const preview = call('webAppPreviewFormat', [CUSTOMER_ID, CARD_A, target, answers]);
    assert.deepEqual(preview.blocking, [], JSON.stringify(preview.blocking));
    const saved = call('webAppSaveFormat',
      [CUSTOMER_ID, CARD_A, target, answers, preview.previewHash]);
    assert.equal(saved.saved, true, JSON.stringify(saved));
    assert.equal(saved.readback, 'OK', JSON.stringify(saved));
    // 読めた兄弟（siblings）でも、読めなかった兄弟（siblingsNotRead）でもよい。
    const siblingIds = saved.siblings.map((item) => item.fileId)
      .concat(saved.siblingsNotRead || []);
    assert.ok(siblingIds.indexOf(world.files.f1) >= 0,
      'カードAの中のフォルダの形式不明は兄弟に入る: ' + JSON.stringify(saved));
    assert.equal(siblingIds.indexOf(world.files.b1), -1,
      'カードBの形式不明は入らない: ' + JSON.stringify(saved));
  });

  // ---- §6 画面の描き方 ----------------------------------------------------

  test('csf 22: 中のフォルダの名前はファイル名の前に文字で出る', () => {
    const world = browserWorld();
    const state = world.ui.state;
    state.selectedFolderId = 'csf-folder';
    state.loadingFiles = false;
    state.files = [
      {fileId: 'csf-ui-1', fileName: '架空_a.csv', lastUpdated: '2026-06-01T00:00:00+09:00',
        size: 10, stateLabel: '取込可能', importable: true, subFolderPath: '家族カード'},
      {fileId: 'csf-ui-2', fileName: '架空_b.csv', lastUpdated: '2026-06-01T00:00:00+09:00',
        size: 10, stateLabel: '取込可能', importable: true, subFolderPath: null},
      {fileId: 'csf-ui-3', fileName: '架空_c.csv', lastUpdated: '2026-06-01T00:00:00+09:00',
        size: 10, stateLabel: '取込可能', importable: true, subFolderPath: '<b>家族</b>'}
    ];
    world.ui.renderFiles();
    const rows = state.files.map((file) => {
      const row = world.ids['file-list'].children[0].children[0].children[1].children
        .filter((child) => child.tagName === 'TR')
        .find((candidate) => candidate.children[0].textContent.indexOf(file.fileName) >= 0);
      return row;
    });
    assert.ok(rows[0] && rows[0].children[0].children.some((child) =>
      String(child.className).split(/\s+/).includes('file-subfolder') &&
      child.textContent === '家族カード / '), '家族カード / がファイル名の前に出る');
    assert.equal(rows[1].children[0].children.some((child) =>
      String(child.className).split(/\s+/).includes('file-subfolder')), false);
    const escaped = rows[2].children[0].children.find((child) =>
      String(child.className).split(/\s+/).includes('file-subfolder'));
    assert.equal(escaped.textContent, '<b>家族</b> / ');
  });

  // ---- §7 診断 -----------------------------------------------------------

  test('csf 23: 診断はインポートシートに入らず、数と道を報告する', () => {
    gas.stubs.reset();
    gas.stubs.createSpreadsheet(MASTER, {sheets: [{name: '仮', values: [['x']]}]});
    gas.stubs.setActiveSpreadsheet(MASTER);
    call('setMasterSpreadsheetId', [MASTER]);
    call('provisionMasterSheets');
    gas.stubs.setSpreadsheetOwner(MASTER, OWNER);
    gas.stubs.setActiveUser(OWNER);
    configureRuntime();
    gas.context.PropertiesService.getScriptProperties()
      .setProperty('CUSTOMER_ROOT_FOLDER_ID', 'csf-diag-root');
    gas.stubs.createFolder('csf-diag-root', {name: '架空共通'});
    gas.stubs.createFolder('csf-diag-cat', {name: '法人', parentId: 'csf-diag-root'});
    gas.stubs.createFolder('csf-diag-cust', {name: '架空顧客', parentId: 'csf-diag-cat'});
    gas.stubs.createFolder('csf-diag-year', {name: '2026年度', parentId: 'csf-diag-cust'});
    gas.stubs.createFolder('csf-diag-acc', {name: '経費', parentId: 'csf-diag-year'});
    const statement = gas.stubs.createFolder('csf-diag-st',
      {name: 'クレカ明細', parentId: 'csf-diag-acc'});
    const card = gas.stubs.createFolder('csf-diag-card',
      {name: '架空カードA', parentId: statement.id, fileIds: []});
    const family = gas.stubs.createFolder('csf-diag-family',
      {name: '家族カード', parentId: card.id, fileIds: []});
    const cardImp = gas.stubs.createFolder('csf-diag-imp-card',
      {name: 'インポートシート', parentId: card.id, fileIds: []});
    const rootImp = gas.stubs.createFolder('csf-diag-imp-root',
      {name: 'インポートシート', parentId: statement.id, fileIds: []});
    putCsv(card, 'csf-diag-f-card', '架空202601.csv');
    putCsv(family, 'csf-diag-f-family', '架空202601_家族.csv');
    putCsv(cardImp, 'csf-diag-f-x1', '架空202601_x1.csv');
    putCsv(rootImp, 'csf-diag-f-x2', '架空202601_x2.csv');
    const report = plain(call('opsDiagnoseCustomerFolder',
      ['架空顧客', {yearFolderId: 'csf-diag-year'}]));
    assert.equal(report.stoppedBy, null);
    assert.equal(report.counts.ignoredFolders, 2);
    assert.equal(report.counts.examined, 2, JSON.stringify(report.counts));
    const paths = report.ignoredFolders.map((path) => path.join('/')).sort();
    assert.deepEqual(paths, [
      '2026年度/経費/クレカ明細/インポートシート',
      '2026年度/経費/クレカ明細/架空カードA/インポートシート'
    ]);
    const examined = report.folders.flatMap((folder) => folder.files).map((file) => file.name);
    assert.deepEqual(examined.sort(), ['架空202601.csv', '架空202601_家族.csv']);
  });

  test('csf 24: カードフォルダの中のインポートシートも読まない', () => {
    const world = buildWorld();
    const familyImp = gas.stubs.createFolder('csf-family-imp',
      {name: 'インポートシート', parentId: FAMILY, fileIds: []});
    const y1 = putCsv(familyImp, 'csf-f-y1', '架空カードA202601_y1.csv');

    const scanned = call('scanUnprocessedFiles', [CUSTOMER_ID])
      .map((candidate) => candidate.fileId);
    assert.equal(scanned.indexOf(y1), -1, '走査の候補に入らない');
    const entries = Array.from(gas.call('webAppCardFolderEntries_', [folderHandle(CARD_A)]))
      .map((entry) => String(entry.file.getId()));
    assert.equal(entries.indexOf(y1), -1, 'カードの一覧に入らない');
    const listed = call('webAppListFolder', [CUSTOMER_ID, CARD_A]);
    assert.equal(listed.files.some((file) => file.fileId === y1), false,
      'ファイルの一覧に入らない');

    gas.stubs.setActiveUser(OWNER);
    const error = caught(() => gas.call('webAppExplainUnknownFile',
      [CUSTOMER_ID, CARD_A, y1]));
    assert.equal(error.name, 'AuthorizationError');
    assert.equal(error.message, '選択されたファイルはこのフォルダにありません。');
  });

  /** freee取込管理の表を、保存済みの対応だけを持つ行で用意する。 */
  function seedFreeeCards(mappings) {
    const accountNames = Object.keys(mappings).map((key) => mappings[key])
      .filter((value, index, values) => values.indexOf(value) === index);
    const sheet = master().insertSheet('freeeカード科目', {maxRows: 20, maxColumns: 11});
    sheet.getRange(1, 1, 1, 11).setValues([['顧客ID', '勘定科目', 'カード候補', '対応',
      'CSVファイル名', 'CSVのSHA-256', 'CSV登録日時', 'CSV登録者', '対応更新日時',
      '対応更新者', '版']]);
    const row = blank(11);
    row[0] = CUSTOMER_ID;
    row[1] = JSON.stringify(accountNames);
    row[2] = JSON.stringify(accountNames);
    row[3] = JSON.stringify(mappings);
    row[4] = '架空科目.csv';
    row[5] = 'a'.repeat(64);
    row[6] = '2026-01-01T00:00:00+09:00';
    row[7] = OWNER;
    row[8] = '2026-01-01T00:00:00+09:00';
    row[9] = OWNER;
    row[10] = 1;
    sheet.appendRow(row);
  }
};
