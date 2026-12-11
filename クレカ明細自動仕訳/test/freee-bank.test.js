'use strict';

/**
 * 口座明細（freee）のサーバー側（仕様 `work/.tmp-spec_freee_bank.md` §4.14）。
 * 値はすべて架空。本番のフォルダ ID・見張り役の ID・顧客名・金額は書かない。
 */
const fs = require('node:fs');
const path = require('node:path');

module.exports = ({test: registerTest, assert, gas}) => {
  const plain = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const OWNER = 'owner@example.invalid';
  const OTHER = 'reviewer@example.invalid';
  const MASTER = 'freee-bank-master-0001';
  const ROOT = 'fbRootFolder00001';
  const QUEUE = 'fbQueueFolder0001';
  const REQUESTS = 'fbRequestsFolder1';
  const STATUS = 'fbStatusFolder001';
  const STATE_ROOT = 'fbStateRoot000001';
  const WORKER_ROOT = 'fbWorkerRoot00001';
  const STATE_DIR = 'fbStateDir0000001';
  const WORKER_DIR = 'fbWorkerDir0000001';
  const OTHER_PARENT = 'fbOtherParent0001';
  const WORKER = '11111111-2222-3333-4444-555555555555';
  const CUSTOMER = 'ZZ0001';
  const CUSTOMER_NAME = '架空商事';
  const PLAN = '2026-12-10_1200';
  const SHA = 'a'.repeat(64);
  const EPOCH = '00000000-0000-4000-8000-000000000900';
  const NOW = Date.parse('2026-12-10T03:00:00.000Z');
  const END_STATES = ['DONE', 'PARTIAL', 'STOPPED', 'UNKNOWN_RESULT', 'FAILED',
    'INTERRUPTED', 'REJECTED', 'EXPIRED'];
  const REQUEST_KEYS = ['v', 'requestId', 'workerId', 'createdAt', 'kind', 'all',
    'managementIds', 'planId', 'planSha256', 'maxRows'];
  const DATE_OLD = '2026-09-01T00:00:00.000Z';

  // テストの前後で世界を元に戻す。時計・差し替えた関数・スタブの仕込みを
  // すべて次のテストへ持ち越さない（pace 3 の時計漏れを防ぐ）。
  const baseClock = gas.evaluate('apiClockNow_');
  const baseAppendAudit = gas.context.appendAuditRowsUnlocked_;
  const baseStateWrite = gas.context.freeeBankStateWrite_;
  let fileSeq = 0;

  function setClock(milliseconds) {
    gas.context.apiClockNow_ = () => milliseconds;
  }
  function restoreClock() {
    gas.context.apiClockNow_ = baseClock;
  }
  function cleanup() {
    restoreClock();
    gas.context.appendAuditRowsUnlocked_ = baseAppendAudit;
    gas.context.freeeBankStateWrite_ = baseStateWrite;
    gas.stubs.onDriveOp(null);
    gas.stubs.setFolderCreateFileFailure('none');
    gas.stubs.setFolderGetFilesByNameFailures([]);
    gas.stubs.setFolderGetFilesByNameFailuresFor(REQUESTS, []);
    gas.stubs.setFolderGetFilesByNameEmptyFor(REQUESTS, []);
    gas.stubs.setScriptCacheFailures({});
    gas.stubs.getScriptLock().reset();
  }

  /** 各テストの終わりに必ず `cleanup()` を通す登録。 */
  const test = (name, fn) => registerTest(name, () => {
    try {
      return fn();
    } finally {
      cleanup();
    }
  });
  function iso(milliseconds) { return new Date(milliseconds).toISOString(); }
  function uuid(number) {
    return '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
  }

  function customerMasterRow() {
    const row = Array(45).fill('');
    row[0] = CUSTOMER;
    row[1] = CUSTOMER_NAME;
    row[2] = true;
    row[3] = 'fbCustomerFolder1';
    row[5] = 'fbCreditTemplate1';
    row[7] = '入力用';
    row[8] = '取引先一覧';
    row[9] = 2; row[10] = 3; row[11] = 4; row[12] = 5;
    row[13] = 6; row[14] = 7; row[15] = '1.0';
    row[16] = OTHER;
    row[29] = 1; row[30] = '{}'; row[33] = 7;
    row[35] = 'INDIVIDUAL'; row[36] = 2026;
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
    gas.stubs.getSpreadsheet(MASTER).getSheetByName('顧客マスター')
      .getRange(2, 1, 1, 45).setValues([customerMasterRow()]);

    gas.stubs.createFolder(ROOT, {name: 'マイドライブ'});
    gas.stubs.setRootFolder(ROOT);
    if (opts.queueParent) gas.stubs.createFolder(opts.queueParent, {name: 'ほかの場所'});
    gas.stubs.createFolder(QUEUE, {name: '口座明細の受け渡し',
      parentId: opts.queueParent || ROOT, ownerEmail: OWNER,
      trashed: opts.queueTrashed === true,
      sharingAccess: opts.queueAccess, sharingPermission: opts.queuePermission});
    if (opts.duplicateQueue) {
      gas.stubs.createFolder(QUEUE + 'x', {name: '口座明細の受け渡し', parentId: ROOT, ownerEmail: OWNER});
    }
    if (!opts.missingRequests) {
      gas.stubs.createFolder(REQUESTS, {name: 'requests', parentId: QUEUE, ownerEmail: OWNER});
    }
    if (opts.duplicateRequests) {
      gas.stubs.createFolder(REQUESTS + 'x', {name: 'requests', parentId: QUEUE, ownerEmail: OWNER});
    }
    if (!opts.missingStatus) {
      gas.stubs.createFolder(STATUS, {name: 'status', parentId: QUEUE, ownerEmail: OWNER});
    }
    if (!opts.missingStateRoot) {
      gas.stubs.createFolder(STATE_ROOT, {name: 'state', parentId: QUEUE, ownerEmail: OWNER});
    }
    if (!opts.missingWorkerRoot) {
      gas.stubs.createFolder(WORKER_ROOT, {name: 'worker', parentId: QUEUE, ownerEmail: OWNER});
    }
    if (!opts.missingStateDir) {
      gas.stubs.createFolder(STATE_DIR, {name: WORKER, parentId: STATE_ROOT, ownerEmail: OWNER});
    }
    if (!opts.missingWorkerDir) {
      gas.stubs.createFolder(WORKER_DIR, {name: WORKER, parentId: WORKER_ROOT, ownerEmail: OWNER});
    }
    if (opts.requestsShared) gas.stubs.setFolderOptions(REQUESTS, {sharingAccess: 'ANYONE_WITH_LINK'});
    if (opts.statusShared) gas.stubs.setFolderOptions(STATUS, {viewers: [OTHER]});
    if (!opts.noProperties) {
      const properties = gas.context.PropertiesService.getScriptProperties();
      properties.setProperty('FREEE_BANK_QUEUE_FOLDER_ID', QUEUE);
      properties.setProperty('FREEE_BANK_WORKER_ID', WORKER);
    }
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.resetApiCallCounts();
    gas.stubs.resetRoundTrips();
    gas.stubs.resetDriveOps();
    gas.stubs.resetWriteLog();
    gas.stubs.clearLogs();
    gas.stubs.resetFileBlobReads();
    gas.stubs.resetFolderSharingAccessCalls();
    setClock(NOW);
  }

  function plainCall(name, args) {
    const result = gas.call(name, args || []);
    return result === undefined ? undefined : plain(result);
  }

  function dirsNow() {
    const result = gas.call('freeeBankDirs_', [false]);
    if (!result.ok) throw new Error('dirs not ready: ' + JSON.stringify(plain(result.missing)));
    return plain(result.dirs);
  }

  function placeFile(folderId, name, content) {
    fileSeq += 1;
    const id = 'fbFile' + fileSeq;
    gas.stubs.createFile(id, {name: name, data: content, contentType: 'application/json'});
    const folder = gas.stubs.getFolder(folderId);
    if (!folder) throw new Error('folder missing: ' + folderId);
    folder.fileIds.push(id);
    return id;
  }
  function replaceFile(id, content) { gas.stubs.setFileContent(id, content); }
  function fileOf(id) { return gas.stubs.getFile(id); }
  function fileText(file) { return file.getBlob().getDataAsString('UTF-8'); }
  function folderFiles(folderId) {
    const folder = gas.stubs.getFolder(folderId);
    return (folder ? folder.fileIds : []).map((id) => gas.stubs.getFile(id)).filter(Boolean);
  }
  function requestFiles() { return folderFiles(REQUESTS); }
  function stateFolderFiles() { return folderFiles(STATE_DIR); }

  function auditRows() {
    const sheet = gas.stubs.getSpreadsheet(MASTER).getSheetByName('監査ログ');
    return sheet.getDataRange().getValues().slice(1)
      .filter((row) => row[0] !== '' && row[0] !== null && row[0] !== undefined);
  }
  function auditOf(type) { return auditRows().filter((row) => String(row[2]) === type); }

  function stateProperty() {
    return gas.context.PropertiesService.getScriptProperties().getProperty('FREEE_BANK_STATE_V1');
  }
  function setStateObject(state) {
    gas.context.PropertiesService.getScriptProperties()
      .setProperty('FREEE_BANK_STATE_V1', JSON.stringify(state));
  }
  function readStateObject() {
    const raw = stateProperty();
    return raw === null ? null : JSON.parse(raw);
  }

  function heartbeatDoc(seq, overrides) {
    const doc = {v: 1, workerId: WORKER, tool: 'watch-fake', busy: null, recent: [],
      epoch: EPOCH, seq: seq, writtenAt: iso(NOW)};
    Object.keys(overrides || {}).forEach((key) => { doc[key] = overrides[key]; });
    return doc;
  }

  function planDoc(overrides) {
    const plan = {planId: PLAN, sha256: SHA, createdAt: '2026-12-10T01:00:00.000Z',
      state: 'done', reasonCode: null, accounts: 2,
      rows: {keep: 5, karibarai: 2, stop: 0}};
    Object.keys(overrides || {}).forEach((key) => { plan[key] = overrides[key]; });
    return plan;
  }

  function customerDoc(overrides) {
    const customer = {managementId: CUSTOMER, name: CUSTOMER_NAME, plan: planDoc(),
      remaining: {keep: 5, karibarai: 2}, notFound: 1, open: 0, lastRun: null};
    Object.keys(overrides || {}).forEach((key) => { customer[key] = overrides[key]; });
    return customer;
  }

  function customersDoc(overrides) {
    const doc = {v: 1, basedOnRequestId: null, journals: 'ok',
      customers: [customerDoc()], epoch: EPOCH, seq: 3, writtenAt: iso(NOW)};
    Object.keys(overrides || {}).forEach((key) => { doc[key] = overrides[key]; });
    return doc;
  }

  function resultDoc(overrides) {
    const result = {exitCode: 0, planId: PLAN, registered: 2, notRun: 1, alreadyDone: 0,
      notFound: 1, companies: {done: 1, stopped: 0, failed: 0, notInFreee: 0},
      rows: {keep: 3, karibarai: 1, stop: 0}, open: []};
    Object.keys(overrides || {}).forEach((key) => { result[key] = overrides[key]; });
    return result;
  }

  function statusDocFor(requestId, stateName, overrides) {
    const end = END_STATES.indexOf(stateName) >= 0;
    const doc = {v: 1, requestId: requestId, kind: 'run', state: stateName, code: null,
      overdue: false, receivedAt: iso(NOW), startedAt: iso(NOW),
      finishedAt: end ? iso(NOW + 60000) : null, progress: null, result: null,
      epoch: EPOCH, seq: 1, writtenAt: iso(NOW + 60000)};
    Object.keys(overrides || {}).forEach((key) => { doc[key] = overrides[key]; });
    return doc;
  }

  function activeState(requestId, kind, overrides) {
    const createdAt = iso(NOW);
    const state = {v: 1, active: {requestId: requestId, token: uuid(500), kind: kind || 'run',
      all: false, managementId: CUSTOMER,
      planId: kind === 'plan' ? null : PLAN, maxRows: kind === 'run' ? 3 : null,
      createdAt: createdAt}, lastWorkerEnded: null,
      recent: [{token: uuid(500), requestId: requestId, kind: kind || 'run',
        createdAt: createdAt, closed: null}]};
    Object.keys(overrides || {}).forEach((key) => { state[key] = overrides[key]; });
    return state;
  }

  function setLastWorkerEnded(requestId) {
    setStateObject({v: 1, active: null, lastWorkerEnded: requestId, recent: []});
  }

  /** 12 分より前に作られた、閉じてよい依頼。 */
  function oldActiveState(requestId, kind) {
    const state = activeState(requestId, kind);
    state.active.createdAt = iso(NOW - 800000);
    state.recent[0].createdAt = state.active.createdAt;
    return state;
  }

  function makeAlive(now) {
    const dirs = dirsNow();
    const id = placeFile(WORKER_DIR, 'heartbeat.json',
      JSON.stringify(heartbeatDoc(1, {writtenAt: iso(now)})));
    setClock(now);
    gas.call('freeeBankWorker_', [dirs, now, WORKER]);
    replaceFile(id, JSON.stringify(heartbeatDoc(2, {writtenAt: iso(now + 1000)})));
    setClock(now + 1000);
    const state = plain(gas.call('freeeBankWorker_', [dirs, now + 1000, WORKER]));
    return {dirs: dirs, id: id, worker: state};
  }

  function planRequest(number, all, managementId) {
    return {kind: 'plan', token: uuid(number), all: all,
      managementId: all ? null : managementId};
  }

  function seenFor(overrides) {
    const seen = {planId: PLAN, sha256: SHA, keep: 5, karibarai: 2, epoch: EPOCH, seq: 3};
    Object.keys(overrides || {}).forEach((key) => { seen[key] = overrides[key]; });
    return seen;
  }

  function runRequest(number, count, seen) {
    return {kind: 'run', token: uuid(number), managementId: CUSTOMER, count: count,
      seen: seen || seenFor()};
  }

  function enqueue(request) { return plainCall('freeeBankEnqueue_', [request]); }

  function deleteAuditSheet() {
    const master = gas.stubs.getSpreadsheet(MASTER);
    master.deleteSheet(master.getSheetByName('監査ログ'));
  }

  // =========================================================================
  // fb 1: プロパティが無いとき
  // =========================================================================
  test('fb 1: プロパティが無ければ bootstrap は今と同じで 3 つの入口は NOT_READY', () => {
    setup({noProperties: true});
    const bootstrap = plainCall('webAppBootstrap', []);
    assert.equal(Object.prototype.hasOwnProperty.call(bootstrap, 'freeeBank'), false);
    const driveBefore = gas.stubs.getDriveOps().length;

    const overview = plainCall('webAppFreeeBankOverview', []);
    assert.equal(overview.ok, false);
    assert.equal(overview.code, 'FREEE_BANK_NOT_READY');
    const status = plainCall('webAppFreeeBankStatus', [uuid(1)]);
    assert.equal(status.phase, 'UNKNOWN');
    assert.equal(status.code, 'FREEE_BANK_NOT_READY');
    const start = plainCall('webAppFreeeBankStart', [planRequest(2, true, null)]);
    assert.equal(start.ok, false);
    assert.equal(start.code, 'FREEE_BANK_NOT_READY');
    assert.equal(requestFiles().length, 0);
    assert.equal(gas.stubs.getDriveOps().length, driveBefore, 'Drive を呼んでいる');
  });

  // =========================================================================
  // fb 2: プロパティがあるとき
  // =========================================================================
  test('fb 2: オーナーの bootstrap にだけ configured が付き、Drive を開かない', () => {
    setup();
    const driveBefore = gas.stubs.getDriveOps().length;
    const ownerBoot = plainCall('webAppBootstrap', []);
    assert.equal(ownerBoot.isOwner, true);
    assert.deepEqual(ownerBoot.freeeBank, {configured: true});
    assert.equal(gas.stubs.getDriveOps().length, driveBefore, 'Drive を呼んでいる');
    const queueOps = gas.stubs.getDriveOps().filter((op) => op.id === QUEUE);
    assert.equal(queueOps.length, 0);

    gas.stubs.setActiveUser(OTHER);
    const otherBoot = plainCall('webAppBootstrap', []);
    assert.equal(otherBoot.isOwner, false);
    assert.equal(Object.prototype.hasOwnProperty.call(otherBoot, 'freeeBank'), false);
  });

  // =========================================================================
  // fb 3: 認可
  // =========================================================================
  test('fb 3: オーナー以外は 3 つの入口で拒否され、控えもファイルも書かない', () => {
    setup();
    gas.stubs.setActiveUser(OTHER);
    gas.stubs.resetPropertyCallCounts();
    const calls = [
      () => gas.call('webAppFreeeBankOverview', []),
      () => gas.call('webAppFreeeBankStart', [planRequest(3, true, null)]),
      () => gas.call('webAppFreeeBankStatus', [uuid(4)])
    ];
    calls.forEach((call) => {
      let thrown = null;
      try { call(); } catch (error) { thrown = error; }
      assert.ok(thrown, '拒否されていない');
      assert.equal(thrown.name, 'AuthorizationError');
    });
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(requestFiles().length, 0);
    assert.equal(auditRows().filter((row) => String(row[2]).indexOf('FREEE_BANK_') === 0).length, 0,
      '拒否されたのに監査を書いた');
    assert.equal(gas.stubs.getDriveOps().filter((op) => op.op === 'createFile').length, 0,
      '拒否されたのにファイルを作った');
  });

  // =========================================================================
  // fb 4: 準備（G6）
  // =========================================================================
  test('fb 4a: 受け渡しフォルダと子フォルダの共有・置き場・持ち主を確かめる', () => {
    const cases = [
      [{queueParent: OTHER_PARENT}, 'QUEUE_NOT_IN_ROOT'],
      [{queueTrashed: true}, 'QUEUE_NOT_PRIVATE'],
      [{queueAccess: 'ANYONE_WITH_LINK'}, 'QUEUE_NOT_PRIVATE'],
      [{requestsShared: true}, 'QUEUE_NOT_PRIVATE'],
      [{statusShared: true}, 'QUEUE_NOT_PRIVATE']
    ];
    cases.forEach((item) => {
      setup(item[0]);
      const readiness = plainCall('freeeBankReadiness_', []);
      assert.equal(readiness.ready, false);
      assert.ok(readiness.missing.indexOf(item[1]) >= 0,
        item[1] + ' が無い: ' + JSON.stringify(readiness.missing));
    });

    setup();
    gas.stubs.setFolderOptions(QUEUE, {editors: [OTHER]});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_NOT_PRIVATE') >= 0);
    setup();
    gas.stubs.setFolderOptions(QUEUE, {viewers: [OTHER]});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_NOT_PRIVATE') >= 0);
    setup();
    gas.stubs.setFolderOptions(QUEUE, {ownerEmail: OTHER});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_NOT_PRIVATE') >= 0);
  });

  test('fb 4b: 子フォルダの欠け・重複と見張り役の子を確かめる', () => {
    setup({missingRequests: true});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_SUBFOLDERS') >= 0);
    setup({duplicateRequests: true});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_SUBFOLDERS') >= 0);
    setup({missingStateDir: true});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('WORKER_FOLDERS') >= 0);
    setup({missingWorkerDir: true});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('WORKER_FOLDERS') >= 0);
  });

  test('fb 4c: 見張り役の子フォルダと queue の permission も秘密でなければ止める', () => {
    setup();
    gas.stubs.setFolderOptions(STATE_DIR, {viewers: [OTHER]});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_NOT_PRIVATE') >= 0);

    setup();
    gas.stubs.setFolderOptions(WORKER_DIR, {ownerEmail: OTHER});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_NOT_PRIVATE') >= 0);

    setup();
    gas.stubs.setFolderOptions(QUEUE, {sharingPermission: 'VIEW'});
    assert.ok(plainCall('freeeBankReadiness_', []).missing.indexOf('QUEUE_NOT_PRIVATE') >= 0);
  });

  // =========================================================================
  // fb 5: 準備のキャッシュ
  // =========================================================================
  test('fb 5: 2 回目の一覧は共有を確かめず、依頼のときは必ず確かめ直す', () => {
    setup();
    plainCall('freeeBankOverview_', []);
    const first = gas.stubs.getFolderSharingAccessCalls();
    assert.ok(first > 0);
    plainCall('freeeBankOverview_', []);
    assert.equal(gas.stubs.getFolderSharingAccessCalls(), first, '共有を確かめ直している');

    makeAlive(NOW);
    gas.stubs.setFolderOptions(REQUESTS, {sharingAccess: 'ANYONE_WITH_LINK'});
    const result = enqueue(planRequest(5, true, null));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'FREEE_BANK_NOT_READY');
    assert.ok(result.missing.indexOf('QUEUE_NOT_PRIVATE') >= 0);
    assert.equal(requestFiles().length, 0);
  });

  // =========================================================================
  // fb 6: 形の確かめ
  // =========================================================================
  const STATUS_KEYS = ['v', 'requestId', 'kind', 'state', 'code', 'overdue', 'receivedAt',
    'startedAt', 'finishedAt', 'progress', 'result', 'epoch', 'seq', 'writtenAt'];

  function validStatusBase(id) { return statusDocFor(id, 'RUNNING'); }

  test('fb 6a: 状態は v・鍵・型・ID・終わり・入れ子の余分をすべて通さない', () => {
    const id = uuid(6);
    assert.equal(gas.call('freeeBankValidStatus_', [validStatusBase(id), id]), true);

    const variants = [];
    const v2 = validStatusBase(id); v2.v = 2; variants.push(v2);
    const extra = validStatusBase(id); extra.extra = 1; variants.push(extra);
    const missing = validStatusBase(id); delete missing.code; variants.push(missing);
    const type = validStatusBase(id); type.seq = '1'; variants.push(type);
    const badId = validStatusBase(id); badId.requestId = 'x'; variants.push(badId);
    variants.push([validStatusBase(id)]);
    const noFinish = validStatusBase(id); noFinish.state = 'DONE'; noFinish.finishedAt = null;
    variants.push(noFinish);
    const badProgress = validStatusBase(id);
    badProgress.progress = {managementId: CUSTOMER, companiesDone: 1, companiesTotal: 2,
      pressed: 0, maxRows: 0, extra: 1};
    variants.push(badProgress);
    const badResult = validStatusBase(id);
    badResult.result = resultDoc({open: [{date: '2026-12-01', amount: '100', account: '消耗品費', extra: 1}]});
    variants.push(badResult);
    const badCompanies = validStatusBase(id);
    badCompanies.result = resultDoc({companies: {done: 1, stopped: 0, failed: 0,
      notInFreee: 0, extra: 1}});
    variants.push(badCompanies);
    const badRows = validStatusBase(id);
    badRows.result = resultDoc({rows: {keep: 3, karibarai: 1, stop: 0, extra: 1}});
    variants.push(badRows);
    const tooManyRows = validStatusBase(id);
    const openRows = [];
    for (let i = 0; i < 201; i += 1) openRows.push({date: null, amount: null, account: null});
    tooManyRows.result = resultDoc({open: openRows});
    variants.push(tooManyRows);
    variants.forEach((doc) => {
      assert.equal(gas.call('freeeBankValidStatus_', [doc, id]), false,
        JSON.stringify(Array.isArray(doc) ? 'array' : Object.keys(doc)));
    });
    assert.equal(gas.call('freeeBankValidStatus_', [validStatusBase(uuid(7)), id]), false);
    assert.equal(Object.keys(validStatusBase(id)).length, STATUS_KEYS.length);
  });

  test('fb 6b: まとめの v・鍵・型・ID・journals・入れ子の余分をすべて通さない', () => {
    assert.equal(gas.call('freeeBankValidCustomers_', [customersDoc()]), true);
    const unreadable = customersDoc({journals: 'unreadable',
      customers: [customerDoc({remaining: null, open: null})]});
    assert.equal(gas.call('freeeBankValidCustomers_', [unreadable]), true);
    const bad = [];
    const v2 = customersDoc({v: 2}); bad.push(v2);
    const extra = customersDoc(); extra.extra = 1; bad.push(extra);
    const missing = customersDoc(); delete missing.journals; bad.push(missing);
    const type = customersDoc({seq: '3'}); bad.push(type);
    bad.push([customersDoc()]);
    const badBased = customersDoc({basedOnRequestId: 'nope'}); bad.push(badBased);
    const okNull = customersDoc({customers: [customerDoc({remaining: null})]}); bad.push(okNull);
    const unreadableNumber = customersDoc({journals: 'unreadable',
      customers: [customerDoc({remaining: null, open: 1})]}); bad.push(unreadableNumber);
    const duplicate = customersDoc({customers: [customerDoc(), customerDoc()]}); bad.push(duplicate);
    const badPlan = customersDoc({customers: [customerDoc({plan: planDoc({state: 'unknown'})})]}); bad.push(badPlan);
    const planExtra = customersDoc({customers: [customerDoc({plan: planDoc({extra: 1})})]}); bad.push(planExtra);
    const planRowsExtra = customersDoc({customers: [customerDoc({
      plan: planDoc({rows: {keep: 5, karibarai: 2, stop: 0, extra: 1}})})]}); bad.push(planRowsExtra);
    const planArray = customersDoc({customers: [customerDoc({plan: []})]}); bad.push(planArray);
    const remainingExtra = customersDoc({customers: [customerDoc({
      remaining: {keep: 5, karibarai: 2, extra: 1}})]}); bad.push(remainingExtra);
    const badLastRun = customersDoc({customers: [customerDoc({
      lastRun: {requestId: 'x', finishedAt: null, registered: 0}})]}); bad.push(badLastRun);
    const lastRunExtra = customersDoc({customers: [customerDoc({
      lastRun: {requestId: uuid(8), finishedAt: null, registered: 0, extra: 1}})]}); bad.push(lastRunExtra);
    bad.forEach((doc) => {
      assert.equal(gas.call('freeeBankValidCustomers_', [doc]), false);
    });
  });

  test('fb 6c: 合図の v・鍵・型・ID・入れ子の余分をすべて通さない', () => {
    assert.equal(gas.call('freeeBankValidHeartbeat_', [heartbeatDoc(1)]), true);
    const bad = [];
    const v2 = heartbeatDoc(1, {v: 2}); bad.push(v2);
    const extra = heartbeatDoc(1); extra.extra = 1; bad.push(extra);
    const missing = heartbeatDoc(1); delete missing.busy; bad.push(missing);
    const type = heartbeatDoc(1, {seq: '1'}); bad.push(type);
    bad.push([heartbeatDoc(1)]);
    const badWorker = heartbeatDoc(1); badWorker.workerId = 'x'; bad.push(badWorker);
    const busyExtra = heartbeatDoc(1, {busy: {requestId: uuid(8), kind: 'plan', extra: 1}});
    bad.push(busyExtra);
    const badBusy = heartbeatDoc(1, {busy: {requestId: uuid(8), kind: 'other'}}); bad.push(badBusy);
    const tooMany = heartbeatDoc(1, {recent: []});
    for (let i = 0; i < 51; i += 1) tooMany.recent.push({requestId: uuid(100 + i), state: 'DONE'});
    bad.push(tooMany);
    const recentExtra = heartbeatDoc(1, {recent: [{requestId: uuid(8), state: 'DONE', extra: 1}]});
    bad.push(recentExtra);
    const badRecent = heartbeatDoc(1, {recent: [{requestId: uuid(8), state: 'NOPE'}]}); bad.push(badRecent);
    bad.forEach((doc) => {
      assert.equal(gas.call('freeeBankValidHeartbeat_', [doc]), false);
    });
  });

  // =========================================================================
  // fb 7: 大きさ
  // =========================================================================
  test('fb 7: 上限を超えるファイルは getBlob を呼ばずに読めない扱い', () => {
    setup();
    const dirs = dirsNow();
    const id = uuid(7);
    const big = '{"pad":"' + 'x'.repeat(262200) + '","v":1}';
    const bigId = placeFile(STATUS, id + '.json', big);
    gas.stubs.resetFileBlobReads();
    const read = plainCall('freeeBankReadJson_', [dirs.status, id + '.json', 262144,
      null]);
    // validate は使わないが、大きさで捨てた後に候補が無いので UNREADABLE。
    assert.equal(read.ok, false);
    assert.equal(read.reason, 'UNREADABLE');
    assert.equal(gas.stubs.getFileBlobReads(bigId), 0, '大きいファイルを読んでいる');

    gas.stubs.setFileContent(bigId, JSON.stringify(validStatusBase(id)));
    const readSmall = gas.call('freeeBankReadJson_', [dirs.status, id + '.json', 262144,
      function(doc) { return gas.call('freeeBankValidStatus_', [doc, id]); }]);
    assert.equal(readSmall.ok, true);
    assert.equal(gas.stubs.getFileBlobReads(bigId), 1);
  });

  // =========================================================================
  // fb 8: 同じ名前が 2 つ
  // =========================================================================
  test('fb 8: 同じ名前は新しい方を選び、11 個なら読めない扱い', () => {
    setup();
    const dirs = dirsNow();
    const id = uuid(8);
    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'RECEIVED', {seq: 2})));
    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'RUNNING', {seq: 5})));
    let read = gas.call('freeeBankReadJson_', [dirs.status, id + '.json', 262144,
      function(doc) { return gas.call('freeeBankValidStatus_', [doc, id]); }]);
    assert.equal(read.ok, true);
    assert.equal(read.doc.seq, 5);

    setup();
    const dirs2 = dirsNow();
    const id2 = uuid(9);
    placeFile(STATUS, id2 + '.json', JSON.stringify(statusDocFor(id2, 'RECEIVED',
      {seq: 2, epoch: uuid(80), writtenAt: iso(NOW - 1000)})));
    placeFile(STATUS, id2 + '.json', JSON.stringify(statusDocFor(id2, 'RUNNING',
      {seq: 1, epoch: uuid(81), writtenAt: iso(NOW + 1000)})));
    read = gas.call('freeeBankReadJson_', [dirs2.status, id2 + '.json', 262144,
      function(doc) { return gas.call('freeeBankValidStatus_', [doc, id2]); }]);
    assert.equal(read.ok, true);
    assert.equal(read.doc.epoch, uuid(81));

    setup();
    const dirs3 = dirsNow();
    const id3 = uuid(10);
    placeFile(STATUS, id3 + '.json', '{broken');
    placeFile(STATUS, id3 + '.json', JSON.stringify(statusDocFor(id3, 'RUNNING')));
    read = gas.call('freeeBankReadJson_', [dirs3.status, id3 + '.json', 262144,
      function(doc) { return gas.call('freeeBankValidStatus_', [doc, id3]); }]);
    assert.equal(read.ok, true);
    assert.equal(read.doc.state, 'RUNNING');

    setup();
    const dirs4 = dirsNow();
    const id4 = uuid(11);
    for (let i = 0; i < 11; i += 1) {
      placeFile(STATUS, id4 + '.json', JSON.stringify(statusDocFor(id4, 'RUNNING', {seq: i + 1})));
    }
    read = gas.call('freeeBankReadJson_', [dirs4.status, id4 + '.json', 262144,
      function(doc) { return gas.call('freeeBankValidStatus_', [doc, id4]); }]);
    assert.equal(read.ok, false);
    assert.equal(read.reason, 'UNREADABLE');
  });

  // =========================================================================
  // fb 9: 合図
  // =========================================================================
  test('fb 9a: 1 回目は CHECKING、違う seq を 2 回で ALIVE、同じ seq は CHECKING', () => {
    setup();
    const dirs = dirsNow();
    const id = placeFile(WORKER_DIR, 'heartbeat.json',
      JSON.stringify(heartbeatDoc(1, {writtenAt: iso(NOW)})));
    let state = plain(gas.call('freeeBankWorker_', [dirs, NOW, WORKER]));
    assert.equal(state.state, 'CHECKING');
    replaceFile(id, JSON.stringify(heartbeatDoc(2, {writtenAt: iso(NOW + 1000)})));
    state = plain(gas.call('freeeBankWorker_', [dirs, NOW + 1000, WORKER]));
    assert.equal(state.state, 'ALIVE');

    setup();
    const dirs2 = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1, {writtenAt: iso(NOW)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs2, NOW, WORKER])).state, 'CHECKING');
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs2, NOW + 1000, WORKER])).state, 'CHECKING');
  });

  test('fb 9b: 古さ・時計のずれ・持ち主違いを止める', () => {
    setup();
    let dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW + 121000)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW, WORKER])).state, 'CLOCK_SKEW');

    setup();
    dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {workerId: uuid(91), writtenAt: iso(NOW)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW, WORKER])).state, 'STOPPED');

    setup();
    dirs = dirsNow();
    makeAliveAt(NOW);
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW + 200000, WORKER])).state, 'STOPPED');

    setup();
    dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1, {writtenAt: iso(NOW)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW, WORKER])).state, 'CHECKING');
    replaceFile(folderFiles(WORKER_DIR)[0].getId(),
      JSON.stringify(heartbeatDoc(2, {writtenAt: iso(NOW + 181000)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW + 181000, WORKER])).state, 'CHECKING');
  });

  function makeAliveAt(now) {
    const dirs = dirsNow();
    const id = placeFile(WORKER_DIR, 'heartbeat.json',
      JSON.stringify(heartbeatDoc(1, {writtenAt: iso(now)})));
    gas.call('freeeBankWorker_', [dirs, now, WORKER]);
    replaceFile(id, JSON.stringify(heartbeatDoc(2, {writtenAt: iso(now + 1000)})));
    gas.call('freeeBankWorker_', [dirs, now + 1000, WORKER]);
    return id;
  }

  test('fb 9c: 古い写しは覚えを変えず、epoch が変わり新しければ新しい観測になる', () => {
    setup();
    const dirs = dirsNow();
    const id = placeFile(WORKER_DIR, 'heartbeat.json',
      JSON.stringify(heartbeatDoc(1, {writtenAt: iso(NOW)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW, WORKER])).state, 'CHECKING');

    // 新しい epoch・新しい writtenAt は、1 回の観測でもう 1 つ分として数える。
    replaceFile(id, JSON.stringify(heartbeatDoc(1, {epoch: uuid(92), writtenAt: iso(NOW + 1000)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW + 1000, WORKER])).state, 'ALIVE');
    let memory = JSON.parse(gas.stubs.getScriptCacheValue('FREEE_BANK_HB_V1_' + WORKER));
    assert.equal(memory.b.epoch, uuid(92), '新しい epoch を覚えていない');

    // 新しい epoch でも writtenAt が古ければ、覚えは動かさない。
    replaceFile(id, JSON.stringify(heartbeatDoc(1, {epoch: uuid(93), writtenAt: iso(NOW - 1000)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW + 1000, WORKER])).state, 'ALIVE');
    memory = JSON.parse(gas.stubs.getScriptCacheValue('FREEE_BANK_HB_V1_' + WORKER));
    assert.equal(memory.b.epoch, uuid(92), '古い写しで覚えが変わった');
    assert.equal(memory.b.writtenAt, iso(NOW + 1000), '古い写しで覚えが変わった');
  });

  test('fb 9d: キャッシュが投げても ALIVE にせず、更新日時を変えても結果は同じ', () => {
    setup();
    const dirs = dirsNow();
    makeAliveAt(NOW);
    gas.stubs.setScriptCacheFailures({get: [new Error('cache down')]});
    assert.notEqual(plain(gas.call('freeeBankWorker_', [dirs, NOW + 1000, WORKER])).state, 'ALIVE');
    gas.stubs.setScriptCacheFailures({});

    setup();
    const dirs2 = dirsNow();
    const id = placeFile(WORKER_DIR, 'heartbeat.json',
      JSON.stringify(heartbeatDoc(1, {writtenAt: iso(NOW)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs2, NOW, WORKER])).state, 'CHECKING');
    gas.stubs.setScriptCacheFailures({put: [new Error('cache down')]});
    replaceFile(id, JSON.stringify(heartbeatDoc(2, {writtenAt: iso(NOW + 1000)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs2, NOW + 1000, WORKER])).state,
      'CHECKING', '覚えを残せないのに ALIVE にした');
    gas.stubs.setScriptCacheFailures({});

    setup();
    const dirs3 = dirsNow();
    const aliveId = makeAliveAt(NOW);
    const before = plain(gas.call('freeeBankWorker_', [dirs3, NOW + 1000, WORKER]));
    gas.stubs.setFileLastUpdated(aliveId, NOW - 999999);
    const after = plain(gas.call('freeeBankWorker_', [dirs3, NOW + 1000, WORKER]));
    assert.equal(before.state, 'ALIVE');
    assert.equal(after.state, before.state, '更新日時で結果が変わる');
  });

  test('fb 9e: 2 分・3 分の境目は「ちょうど」を通し、1 ミリ秒超で止める', () => {
    // writtenAt がちょうど 120000ms 先 → CLOCK_SKEW にしない。120001ms → CLOCK_SKEW。
    setup();
    let dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW + 120000)})));
    assert.notEqual(plain(gas.call('freeeBankWorker_', [dirs, NOW, WORKER])).state, 'CLOCK_SKEW');
    setup();
    dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW + 120001)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW, WORKER])).state, 'CLOCK_SKEW');

    // 合図の古さがちょうど 180000ms → STOPPED にしない。180001ms → STOPPED。
    setup();
    dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW)})));
    assert.notEqual(plain(gas.call('freeeBankWorker_', [dirs, NOW + 180000, WORKER])).state, 'STOPPED');
    setup();
    dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW + 180001, WORKER])).state, 'STOPPED');

    // 最初に見た時刻からちょうど 180000ms → まだ ALIVE。180001ms → CHECKING。
    setup();
    dirs = dirsNow();
    let id = placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW)})));
    gas.call('freeeBankWorker_', [dirs, NOW, WORKER]);
    replaceFile(id, JSON.stringify(heartbeatDoc(2, {writtenAt: iso(NOW + 180000)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW + 180000, WORKER])).state, 'ALIVE');

    setup();
    dirs = dirsNow();
    id = placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW)})));
    gas.call('freeeBankWorker_', [dirs, NOW, WORKER]);
    replaceFile(id, JSON.stringify(heartbeatDoc(2, {writtenAt: iso(NOW + 180001)})));
    assert.equal(plain(gas.call('freeeBankWorker_', [dirs, NOW + 180001, WORKER])).state, 'CHECKING');
  });

  // =========================================================================
  // fb 10〜12: 依頼の中身
  // =========================================================================
  test('fb 10: 全顧客の下見の依頼は 10 個の鍵をこの順で書く', () => {
    setup();
    makeAlive(NOW);
    const result = enqueue(planRequest(10, true, null));
    assert.equal(result.ok, true);
    assert.equal(result.duplicate, false);
    const files = requestFiles();
    assert.equal(files.length, 1);
    assert.equal(files[0].getName(), result.requestId + '.json');
    const body = JSON.parse(fileText(files[0]));
    assert.deepEqual(Object.keys(body), REQUEST_KEYS);
    assert.equal(body.requestId, result.requestId);
    assert.equal(body.workerId, WORKER);
    assert.equal(body.kind, 'plan');
    assert.equal(body.all, true);
    assert.deepEqual(body.managementIds, []);
    assert.equal(body.planId, null);
    assert.equal(body.planSha256, null);
    assert.equal(body.maxRows, null);
    assert.equal(new Date(Date.parse(body.createdAt)).toISOString(), body.createdAt);
  });

  test('fb 11: 1 顧客の下見は all:false で、記録が読めなくても出せる', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc({journals: 'unreadable',
      customers: [customerDoc({remaining: null, open: null})]})));
    let result = enqueue(planRequest(11, false, CUSTOMER));
    assert.equal(result.ok, true);
    const body = JSON.parse(fileText(requestFiles()[0]));
    assert.equal(body.all, false);
    assert.deepEqual(body.managementIds, [CUSTOMER]);

    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    result = enqueue(planRequest(12, false, 'ZZ9999'));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'UNKNOWN_CUSTOMER');
    assert.equal(requestFiles().length, 0);
  });

  test('fb 12: 登録の依頼はサーバーが読んだ値と count そのままを使う', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    const result = enqueue(runRequest(13, 3));
    assert.equal(result.ok, true);
    const body = JSON.parse(fileText(requestFiles()[0]));
    assert.equal(body.kind, 'run');
    assert.equal(body.planId, PLAN);
    assert.equal(body.planSha256, SHA);
    assert.equal(body.maxRows, 3);
    assert.deepEqual(body.managementIds, [CUSTOMER]);
    const audit = auditOf('FREEE_BANK_REQUEST');
    assert.equal(audit.length, 1);
    const after = JSON.parse(String(audit[0][10]));
    assert.deepEqual(after.remaining, {keep: 5, karibarai: 2});
  });

  test('fb 12b: 依頼の planId は画面から来た値ではなくサーバーが読んだ値', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    let reads = 0;
    const seen = {sha256: SHA, keep: 5, karibarai: 2, epoch: EPOCH, seq: 3};
    Object.defineProperty(seen, 'planId', {
      enumerable: true,
      get() {
        reads += 1;
        return reads <= 2 ? PLAN : '2026-12-10_9999';
      }
    });
    const result = enqueue(runRequest(15, 1, seen));
    assert.equal(result.ok, true);
    const body = JSON.parse(fileText(requestFiles()[0]));
    assert.equal(body.planId, PLAN);
  });

  // =========================================================================
  // fb 13: G1
  // =========================================================================
  test('fb 13: seen の 6 つが 1 つでも違えば STALE_VIEW で何も書かない', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    const variants = [
      {planId: '2026-12-10_9999'},
      {sha256: 'b'.repeat(64)},
      {keep: 4},
      {karibarai: 1},
      {epoch: uuid(999)},
      {seq: 4}
    ];
    variants.forEach((variant) => {
      const result = enqueue(runRequest(20, 1, seenFor(variant)));
      assert.equal(result.ok, false);
      assert.equal(result.code, 'STALE_VIEW', JSON.stringify(variant));
    });
    assert.equal(auditOf('FREEE_BANK_REQUEST').length, 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(requestFiles().length, 0);

    // 画面が開いた後にまとめが書き直された（seq が進んだ）だけでも古い。
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc(
      {seq: 4, writtenAt: iso(NOW + 5000)})));
    const stale = enqueue(runRequest(27, 1));
    assert.equal(stale.code, 'STALE_VIEW');
    assert.equal(requestFiles().length, 0);
  });

  // =========================================================================
  // fb 14: count
  // =========================================================================
  test('fb 14: count の型・範囲を確かめ、残りの合計ちょうどは通る', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    [0, -1, 1.5, '3'].forEach((count, index) => {
      const result = enqueue(runRequest(30 + index, count));
      assert.equal(result.ok, false);
      assert.equal(result.code, 'BAD_REQUEST', String(count));
    });
    let result = enqueue(runRequest(40, 8));
    assert.equal(result.code, 'BAD_COUNT');
    assert.equal(requestFiles().length, 0);
    result = enqueue(runRequest(41, 7));
    assert.equal(result.ok, true);
    assert.equal(requestFiles().length, 1);
  });

  // =========================================================================
  // fb 15: F4
  // =========================================================================
  function prepareRun(docOverrides) {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc(docOverrides)));
  }

  test('fb 15a: journals・open・plan の状態で登録を止める', () => {
    prepareRun({journals: 'unreadable', customers: [customerDoc({remaining: null, open: null})]});
    assert.equal(enqueue(runRequest(50, 1)).code, 'JOURNALS_UNREADABLE');

    prepareRun({customers: [customerDoc({open: 1})]});
    assert.equal(enqueue(runRequest(51, 1)).code, 'OPEN_RECORD');

    prepareRun({customers: [customerDoc({plan: planDoc({state: 'stopped'})})]});
    assert.equal(enqueue(runRequest(52, 1)).code, 'NOT_PLANNED');

    prepareRun({customers: [customerDoc({plan: planDoc({state: 'failed'})})]});
    assert.equal(enqueue(runRequest(53, 1)).code, 'NOT_PLANNED');

    prepareRun({customers: [customerDoc({plan: planDoc({sha256: null})})]});
    assert.equal(enqueue(runRequest(54, 1)).code, 'NOT_PLANNED');
  });

  test('fb 15b: まとめが今のものかを lastWorkerEnded と比べる', () => {
    setup();
    makeAlive(NOW);
    setLastWorkerEnded(uuid(800));
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc(
      {basedOnRequestId: uuid(801)})));
    let result = enqueue(runRequest(55, 1));
    assert.equal(result.code, 'CUSTOMERS_NOT_CURRENT');
    assert.equal(requestFiles().length, 0);

    setup();
    makeAlive(NOW);
    setLastWorkerEnded(uuid(802));
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc(
      {basedOnRequestId: uuid(802)})));
    result = enqueue(runRequest(56, 1));
    assert.equal(result.ok, true);
  });

  // =========================================================================
  // fb 16: G3
  // =========================================================================
  test('fb 16: 見張り役が ALIVE でない・busy のときは依頼を出さない', () => {
    function nothingWritten(label) {
      assert.equal(requestFiles().length, 0, label + ': 依頼ファイルを作った');
      assert.equal(auditOf('FREEE_BANK_REQUEST').length, 0, label + ': 依頼の監査を書いた');
    }

    setup();
    let dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1, {writtenAt: iso(NOW)})));
    gas.call('freeeBankWorker_', [dirs, NOW, WORKER]);
    let result = enqueue(planRequest(60, true, null));
    assert.equal(result.code, 'WORKER_NOT_ALIVE');
    assert.equal(result.worker, 'CHECKING');
    nothingWritten('CHECKING');

    setup();
    result = enqueue(planRequest(61, true, null));
    assert.equal(result.code, 'WORKER_NOT_ALIVE');
    assert.equal(result.worker, 'STOPPED');
    nothingWritten('STOPPED');

    setup();
    dirs = dirsNow();
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW + 121000)})));
    result = enqueue(planRequest(62, true, null));
    assert.equal(result.code, 'WORKER_NOT_ALIVE');
    assert.equal(result.worker, 'CLOCK_SKEW');
    nothingWritten('CLOCK_SKEW');

    setup();
    makeAlive(NOW);
    const id = folderFiles(WORKER_DIR)[0].getId();
    replaceFile(id, JSON.stringify(heartbeatDoc(3, {writtenAt: iso(NOW + 1000),
      busy: {requestId: uuid(63), kind: 'plan'}})));
    result = enqueue(planRequest(64, true, null));
    assert.equal(result.code, 'WORKER_BUSY');
    nothingWritten('WORKER_BUSY');
  });

  // =========================================================================
  // fb 17: G2
  // =========================================================================
  test('fb 17: 監査が書けなければ何も作らず、順は 監査→控え→createFile', () => {
    setup();
    makeAlive(NOW);
    deleteAuditSheet();
    let thrown = null;
    try { gas.call('freeeBankEnqueue_', [planRequest(70, true, null)]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    assert.equal(thrown.code, 'REQUIRED_LOG_WRITE_FAILED');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(requestFiles().length, 0);

    setup();
    makeAlive(NOW);
    const order = [];
    const originalAudit = gas.context.appendAuditRowsUnlocked_;
    const originalState = gas.context.freeeBankStateWrite_;
    gas.stubs.onDriveOp((op) => { if (op.op === 'createFile') order.push('file'); });
    gas.context.appendAuditRowsUnlocked_ = function() {
      order.push('audit');
      assert.equal(gas.stubs.getPropertyWrites().length, 0, '監査より先に控えを書いた');
      return originalAudit.apply(null, arguments);
    };
    gas.context.freeeBankStateWrite_ = function() {
      order.push('state');
      assert.equal(gas.stubs.getDriveOps().filter((op) => op.op === 'createFile').length, 0,
        '控えより先にファイルを作った');
      return originalState.apply(null, arguments);
    };
    try {
      const result = enqueue(planRequest(71, true, null));
      assert.equal(result.ok, true);
    } finally {
      gas.context.appendAuditRowsUnlocked_ = originalAudit;
      gas.context.freeeBankStateWrite_ = originalState;
      gas.stubs.onDriveOp(null);
    }
    assert.deepEqual(order, ['audit', 'state', 'file']);

    const audit = auditOf('FREEE_BANK_REQUEST');
    const afterText = String(audit[0][10]);
    assert.ok(afterText.indexOf(QUEUE) < 0);
    assert.ok(afterText.indexOf(WORKER) < 0);
    assert.ok(afterText.indexOf(CUSTOMER_NAME) < 0);
  });

  // =========================================================================
  // fb 18: G4
  // =========================================================================
  test('fb 18: 動いている依頼がある間は 2 つ目を出さず、ロックが取れなければ例外', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    const first = enqueue(runRequest(80, 1));
    assert.equal(first.ok, true);
    const second = enqueue(planRequest(81, true, null));
    assert.equal(second.code, 'REQUEST_ACTIVE');
    assert.equal(requestFiles().length, 1);

    setup();
    makeAlive(NOW);
    gas.stubs.getScriptLock().setTryLockResults([false]);
    let thrown = null;
    try { gas.call('freeeBankEnqueue_', [planRequest(82, true, null)]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    assert.equal(thrown.code, 'LEASE_CONFLICT');
    assert.equal(requestFiles().length, 0);
  });

  // =========================================================================
  // fb 19: G5
  // =========================================================================
  test('fb 19: 同じ token は終わった後でも同じ依頼を返し、二重に作らない', () => {
    setup();
    makeAlive(NOW);
    const request = planRequest(90, true, null);
    const first = enqueue(request);
    const again = enqueue(request);
    assert.equal(again.ok, true);
    assert.equal(again.duplicate, true);
    assert.equal(again.requestId, first.requestId);
    assert.equal(requestFiles().length, 1);
    assert.equal(auditOf('FREEE_BANK_REQUEST').length, 1);

    placeFile(STATUS, first.requestId + '.json',
      JSON.stringify(statusDocFor(first.requestId, 'DONE', {result: resultDoc()})));
    const phase = plainCall('freeeBankStatus_', [first.requestId]);
    assert.equal(phase.phase, 'DONE');
    const afterClose = enqueue(request);
    assert.equal(afterClose.duplicate, true);
    assert.equal(afterClose.requestId, first.requestId);
    assert.equal(requestFiles().length, 1);
  });

  // =========================================================================
  // fb 20: F1
  // =========================================================================
  test('fb 20: createFile は 1 回だけ。投げても作り直さず、控えも戻さない', () => {
    setup();
    makeAlive(NOW);
    gas.stubs.setFolderCreateFileFailure('throwBefore');
    let result = enqueue(planRequest(100, true, null));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'FREEE_BANK_START_UNCONFIRMED');
    assert.ok(result.requestId);
    const firstId = result.requestId;
    assert.equal(gas.stubs.getFolderCreateFileCalls(), 1);
    assert.equal(requestFiles().length, 0);
    let state = readStateObject();
    assert.ok(state.active, '控えの active を戻した');
    assert.equal(state.active.requestId, firstId);
    assert.equal(state.recent[0].closed, null);
    assert.equal(auditOf('FREEE_BANK_REQUEST')
      .filter((row) => String(row[11]) === 'WEBAPP_FAILED').length, 1,
    '未確認の失敗の監査を書いていない');

    // 新しい token でも、動いている（かもしれない）依頼がある間は出さない。
    const second = enqueue(planRequest(101, true, null));
    assert.equal(second.code, 'REQUEST_ACTIVE');
    assert.equal(requestFiles().length, 0);
    assert.equal(readStateObject().active.requestId, firstId);

    // 出口: 状態のファイルが無く、合図が G11 を満たせば 12 分で閉じる。
    const heartbeatId = folderFiles(WORKER_DIR)[0].getId();
    const createdAtMs = Date.parse(state.active.createdAt);
    const closeAt = createdAtMs + 720000;
    replaceFile(heartbeatId, JSON.stringify(heartbeatDoc(9, {writtenAt: iso(closeAt)})));
    gas.stubs.setFolderCreateFileFailure('none');
    setClock(closeAt);
    const closed = plainCall('freeeBankStatus_', [firstId]);
    assert.equal(closed.phase, 'NOT_DELIVERED');
    assert.equal(readStateObject().active, null);
    assert.equal(readStateObject().lastWorkerEnded, null);

    // 閉じた後は次の依頼を出せる（合図を 2 回見せて ALIVE にする）。
    const dirs = dirsNow();
    replaceFile(heartbeatId, JSON.stringify(heartbeatDoc(10, {writtenAt: iso(closeAt)})));
    gas.call('freeeBankWorker_', [dirs, closeAt, WORKER]);
    replaceFile(heartbeatId, JSON.stringify(heartbeatDoc(11, {writtenAt: iso(closeAt + 1000)})));
    setClock(closeAt + 1000);
    const next = enqueue(planRequest(102, true, null));
    assert.equal(next.ok, true);
    assert.equal(requestFiles().length, 1);

    setup();
    makeAlive(NOW);
    gas.stubs.setFolderCreateFileFailure('throwAfter');
    result = enqueue(planRequest(103, true, null));
    assert.equal(result.ok, true);
    assert.equal(gas.stubs.getFolderCreateFileCalls(), 1);
    assert.equal(requestFiles().length, 1);

    setup();
    makeAlive(NOW);
    gas.stubs.setFolderGetFilesByNameFailuresFor(REQUESTS, [true]);
    result = enqueue(planRequest(104, true, null));
    assert.equal(result.code, 'FREEE_BANK_START_UNCONFIRMED');
    assert.ok(result.requestId);
    assert.equal(gas.stubs.getFolderCreateFileCalls(), 1);
    assert.ok(readStateObject().active);
    assert.equal(readStateObject().active.requestId, result.requestId);
    assert.equal(requestFiles().length, 1);
  });

  test('fb 20d: createFile が正常に返ったのに 0 個なら控えを戻さず UNCONFIRMED', () => {
    setup();
    makeAlive(NOW);
    gas.stubs.setFolderGetFilesByNameEmptyFor(REQUESTS, [true]);
    const result = enqueue(planRequest(103, true, null));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'FREEE_BANK_START_UNCONFIRMED');
    assert.ok(result.requestId);
    assert.equal(gas.stubs.getFolderCreateFileCalls(), 1);
    // 控えは残す。画面は動いている依頼として見張り、届かなければ G11 が閉じる。
    assert.ok(readStateObject().active);
    assert.equal(readStateObject().active.requestId, result.requestId);
    assert.equal(requestFiles().length, 1);
    assert.equal(auditOf('FREEE_BANK_REQUEST').filter((row) => String(row[11]) === 'WEBAPP_FAILED').length,
      0, '失敗の監査を書いた');
  });

  test('fb 20e: 控えの書き込みが投げたら依頼ファイルを作らず、失敗の監査を 1 行書く', () => {
    setup();
    makeAlive(NOW);
    const original = gas.context.freeeBankStateWrite_;
    gas.context.freeeBankStateWrite_ = function() { throw new Error('state down'); };
    let result;
    try {
      result = enqueue(planRequest(104, true, null));
    } finally {
      gas.context.freeeBankStateWrite_ = original;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'FREEE_BANK_WRITE_FAILED');
    assert.equal(gas.stubs.getFolderCreateFileCalls(), 0, 'createFile を呼んだ');
    assert.equal(requestFiles().length, 0);
    const rows = auditOf('FREEE_BANK_REQUEST');
    assert.equal(rows.length, 2);
    assert.equal(rows.filter((row) => String(row[11]) === 'WEBAPP').length, 1);
    assert.equal(rows.filter((row) => String(row[11]) === 'WEBAPP_FAILED').length, 1);
  });

  // =========================================================================
  // fb 21: F2
  // =========================================================================
  test('fb 21: 余分な鍵やパスを含む管理 ID は BAD_REQUEST', () => {
    setup();
    makeAlive(NOW);
    const extraPlan = planRequest(110, true, null);
    extraPlan.planId = PLAN;
    assert.equal(enqueue(extraPlan).code, 'BAD_REQUEST');
    const extraRun = runRequest(111, 1);
    extraRun.workerId = WORKER;
    assert.equal(enqueue(extraRun).code, 'BAD_REQUEST');
    const badId = planRequest(112, false, '../x');
    assert.equal(enqueue(badId).code, 'BAD_REQUEST');
    assert.equal(requestFiles().length, 0);
  });

  // =========================================================================
  // fb 22: F3
  // =========================================================================
  test('fb 22: 控えが壊れていれば依頼を出さず、プロパティも書き換えない', () => {
    setup();
    makeAlive(NOW);
    gas.context.PropertiesService.getScriptProperties()
      .setProperty('FREEE_BANK_STATE_V1', '{"v":2}');
    gas.stubs.resetPropertyCallCounts();
    const result = enqueue(planRequest(120, true, null));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'FREEE_BANK_STATE_INVALID');
    assert.equal(requestFiles().length, 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
  });

  // =========================================================================
  // fb 23: G7
  // =========================================================================
  test('fb 23: 終わっていない間は Sheets API を呼ばず、監査も書かない', () => {
    setup();
    const dirs = dirsNow();
    const id = uuid(130);
    setStateObject(activeState(id, 'run'));
    gas.stubs.resetPropertyCallCounts();
    let auditBefore = auditRows().length;
    let status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'WAITING');
    assert.equal(auditRows().length, auditBefore);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.deepEqual(gas.stubs.getApiCallCounts(),
      {batchGet: 0, get: 0, cellsRead: 0, batchUpdate: 0, rangesWritten: 0, cellsWritten: 0});

    const fileId = placeFile(STATUS, id + '.json',
      JSON.stringify(statusDocFor(id, 'RECEIVED', {seq: 1})));
    status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'RECEIVED');
    assert.equal(status.worker, 'STOPPED');

    replaceFile(fileId, JSON.stringify(statusDocFor(id, 'LOGIN_WAIT', {seq: 2})));
    status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'LOGIN_WAIT');

    replaceFile(fileId, JSON.stringify(statusDocFor(id, 'RUNNING', {seq: 3, overdue: true,
      progress: {managementId: CUSTOMER, companiesDone: 1, companiesTotal: 3,
        pressed: 2, maxRows: 7}})));
    status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'RUNNING');
    assert.equal(status.overdue, true);
    assert.equal(status.progress.pressed, 2);
    assert.equal(auditRows().length, auditBefore);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.deepEqual(gas.stubs.getApiCallCounts(),
      {batchGet: 0, get: 0, cellsRead: 0, batchUpdate: 0, rangesWritten: 0, cellsWritten: 0});
  });

  // =========================================================================
  // fb 24: 終わり
  // =========================================================================
  test('fb 24: 8 つの終わりの状態で 1 行だけ監査し、2 回目は増やさない', () => {
    setup();
    END_STATES.forEach((stateName, index) => {
      const id = uuid(140 + index);
      setStateObject(activeState(id, 'run'));
      placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, stateName, {
        seq: 1,
        result: stateName === 'DONE' || stateName === 'UNKNOWN_RESULT' ? resultDoc({
          open: stateName === 'UNKNOWN_RESULT' ?
            [{date: '2026-12-01', amount: '1200', account: '消耗品費'}] : []
        }) : null
      })));
      const before = auditOf('FREEE_BANK_END').length;
      const status = plainCall('freeeBankStatus_', [id]);
      assert.equal(status.phase, stateName);
      assert.equal(auditOf('FREEE_BANK_END').length, before + 1);
      const state = readStateObject();
      assert.equal(state.active, null);
      assert.equal(state.lastWorkerEnded, id);
      assert.equal(state.recent[0].closed, 'WORKER');
      if (status.result) {
        assert.equal(Object.prototype.hasOwnProperty.call(status.result, 'exitCode'), false);
        assert.equal(Object.prototype.hasOwnProperty.call(status.result, 'planId'), false);
      }
      const again = plainCall('freeeBankStatus_', [id]);
      assert.equal(again.phase, stateName);
      assert.equal(auditOf('FREEE_BANK_END').length, before + 1);
    });
    const openStatus = plainCall('freeeBankStatus_', [uuid(999)]);
    assert.equal(openStatus.phase, 'NONE');
  });

  // =========================================================================
  // fb 25: F5
  // =========================================================================
  test('fb 25: 終わりの監査が書けない間は控えを残し、書けるようになると閉じる', () => {
    setup();
    const id = uuid(160);
    setStateObject(activeState(id, 'run'));
    gas.stubs.resetPropertyCallCounts();
    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'DONE', {result: resultDoc()})));
    let broken = true;
    const original = gas.context.appendAuditRowsUnlocked_;
    gas.context.appendAuditRowsUnlocked_ = function(entries) {
      if (broken && entries && entries.length && entries[0].type === 'FREEE_BANK_END') {
        throw new Error('audit down');
      }
      return original.apply(null, arguments);
    };
    try {
      const status = plainCall('freeeBankStatus_', [id]);
      assert.equal(status.phase, 'UNKNOWN');
      assert.equal(readStateObject().active.requestId, id);
      assert.equal(gas.stubs.getPropertyWrites().length, 0);

      const blocked = enqueue(planRequest(161, true, null));
      assert.equal(blocked.code, 'REQUEST_ACTIVE');

      broken = false;
      const closed = plainCall('freeeBankStatus_', [id]);
      assert.equal(closed.phase, 'DONE');
      assert.equal(readStateObject().active, null);
    } finally {
      gas.context.appendAuditRowsUnlocked_ = original;
    }
  });

  test('fb 25b: 控えの書き込みが投げても、終わりの監査は 1 行のまま', () => {
    setup();
    const id = uuid(266);
    setStateObject(activeState(id, 'run'));
    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'DONE', {result: resultDoc()})));
    const original = gas.context.freeeBankStateWrite_;
    let failures = 2;
    gas.context.freeeBankStateWrite_ = function() {
      if (failures > 0) {
        failures -= 1;
        throw new Error('state down');
      }
      return original.apply(null, arguments);
    };
    try {
      let status = plainCall('freeeBankStatus_', [id]);
      assert.equal(status.phase, 'UNKNOWN');
      status = plainCall('freeeBankStatus_', [id]);
      assert.equal(status.phase, 'UNKNOWN');
      status = plainCall('freeeBankStatus_', [id]);
      assert.equal(status.phase, 'DONE');
    } finally {
      gas.context.freeeBankStateWrite_ = original;
    }
    assert.equal(auditOf('FREEE_BANK_END').length, 1, '終わりの監査を繰り返した');
    assert.equal(readStateObject().active, null);
    assert.equal(readStateObject().lastWorkerEnded, id);
  });

  test('fb 25c: 終わりの印は理由ごと。NOT_DELIVERED が WORKER の監査を抑えない', () => {
    setup();
    const id = uuid(267);
    setStateObject(activeState(id, 'plan', {active: {
      requestId: id, token: uuid(500), kind: 'plan', all: true, managementId: null,
      planId: null, maxRows: null, createdAt: iso(NOW)}}));
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW + 720000)})));
    setClock(NOW + 720000);
    const original = gas.context.freeeBankStateWrite_;
    let failures = 1;
    gas.context.freeeBankStateWrite_ = function() {
      if (failures > 0) {
        failures -= 1;
        throw new Error('state down');
      }
      return original.apply(null, arguments);
    };
    let status;
    try {
      status = plainCall('freeeBankStatus_', [id]);
      assert.equal(status.phase, 'UNKNOWN');
    } finally {
      gas.context.freeeBankStateWrite_ = original;
    }
    let rows = auditOf('FREEE_BANK_END');
    assert.equal(rows.length, 1);
    assert.equal(String(rows[0][11]), 'NOT_DELIVERED');
    assert.equal(readStateObject().active.requestId, id);

    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'EXPIRED')));
    status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'EXPIRED');
    rows = auditOf('FREEE_BANK_END');
    assert.equal(rows.length, 2, 'WORKER の監査が NOT_DELIVERED に抑えられた');
    assert.equal(String(rows[1][11]), 'WORKER');
    assert.equal(readStateObject().active, null);
    assert.equal(readStateObject().lastWorkerEnded, id);
  });

  test('fb 25d: 依頼中の終わりの控えが書けなければ、次の依頼は REQUEST_ACTIVE で作らない', () => {
    setup();
    const id = uuid(268);
    setStateObject(activeState(id, 'run'));
    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'DONE', {result: resultDoc()})));
    const original = gas.context.freeeBankStateWrite_;
    let failures = 1;
    gas.context.freeeBankStateWrite_ = function() {
      if (failures > 0) {
        failures -= 1;
        throw new Error('state down');
      }
      return original.apply(null, arguments);
    };
    let result;
    try {
      result = enqueue(planRequest(269, true, null));
    } finally {
      gas.context.freeeBankStateWrite_ = original;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'REQUEST_ACTIVE');
    assert.equal(requestFiles().length, 0);
    assert.equal(gas.stubs.getDriveOps().filter((op) => op.op === 'createFile').length, 0);
    assert.equal(readStateObject().active.requestId, id);
  });

  // =========================================================================
  // fb 26: G8
  // =========================================================================
  test('fb 26: 壊れた・知らない鍵・違う ID・古い写しは UNKNOWN のまま', () => {
    setup();
    const id = uuid(170);
    setStateObject(activeState(id, 'run'));
    gas.stubs.resetPropertyCallCounts();
    const fileId = placeFile(STATUS, id + '.json', '{broken');
    let status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'UNKNOWN');
    assert.equal(readStateObject().active.requestId, id);

    const extra = statusDocFor(id, 'RUNNING'); extra.extra = 1;
    replaceFile(fileId, JSON.stringify(extra));
    assert.equal(plainCall('freeeBankStatus_', [id]).phase, 'UNKNOWN');

    replaceFile(fileId, JSON.stringify(statusDocFor(uuid(171), 'RUNNING')));
    assert.equal(plainCall('freeeBankStatus_', [id]).phase, 'UNKNOWN');

    replaceFile(fileId, JSON.stringify(statusDocFor(id, 'RUNNING', {seq: 5})));
    assert.equal(plainCall('freeeBankStatus_', [id]).phase, 'RUNNING');
    replaceFile(fileId, JSON.stringify(statusDocFor(id, 'RUNNING', {seq: 4, writtenAt: iso(NOW + 90000)})));
    assert.equal(plainCall('freeeBankStatus_', [id]).phase, 'UNKNOWN');
    replaceFile(fileId, JSON.stringify(statusDocFor(id, 'RUNNING', {seq: 6, writtenAt: iso(NOW + 100000)})));
    assert.equal(plainCall('freeeBankStatus_', [id]).phase, 'RUNNING');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
  });

  test('fb 26b: まとめは前に見た seq より古い写しを使わず、依頼も出さない', () => {
    setup();
    makeAlive(NOW);
    const fileId = placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc(
      {seq: 5, writtenAt: iso(NOW + 60000)})));
    let overview = plainCall('freeeBankOverview_', []);
    assert.equal(overview.customers.state, 'OK');
    assert.equal(overview.customers.seq, 5);
    const seenEntries = gas.stubs.getScriptCacheEntries();
    assert.ok(Object.prototype.hasOwnProperty.call(seenEntries, 'FREEE_BANK_SEEN_V1_C_' + WORKER),
      '見張り役ごとの印が無い');
    assert.equal(Object.prototype.hasOwnProperty.call(seenEntries, 'FREEE_BANK_SEEN_V1_C'), false,
      '見張り役をまたぐ印がある');

    replaceFile(fileId, JSON.stringify(customersDoc({seq: 4, writtenAt: iso(NOW)})));
    overview = plainCall('freeeBankOverview_', []);
    assert.equal(overview.customers.state, 'UNREADABLE');

    const result = enqueue(runRequest(172, 1));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CUSTOMERS_UNREADABLE');
    assert.equal(requestFiles().length, 0);
  });

  // =========================================================================
  // fb 27: G11
  // =========================================================================
  function notDeliveredWorld(heartbeatOverrides, statusContent, heartbeatContent) {
    setup();
    const id = uuid(180);
    setStateObject(activeState(id, 'plan', {active: {
      requestId: id, token: uuid(500), kind: 'plan', all: true, managementId: null,
      planId: null, maxRows: null, createdAt: iso(NOW)}}));
    placeFile(WORKER_DIR, 'heartbeat.json', heartbeatContent === undefined ?
      JSON.stringify(heartbeatDoc(1,
        Object.assign({writtenAt: iso(NOW + 720000)}, heartbeatOverrides || {}))) :
      heartbeatContent);
    if (statusContent !== undefined) placeFile(STATUS, id + '.json', statusContent);
    setClock(NOW + 720000);
    return id;
  }

  test('fb 27: 状態が無く合図がそろって 12 分経てば NOT_DELIVERED、1 つでも欠ければ残す', () => {
    let id = notDeliveredWorld({}, undefined);
    let status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'NOT_DELIVERED');
    assert.equal(auditOf('FREEE_BANK_END').length, 1);
    assert.equal(String(auditOf('FREEE_BANK_END')[0][11]), 'NOT_DELIVERED');
    assert.equal(readStateObject().active, null);
    assert.equal(readStateObject().lastWorkerEnded, null);

    // 届いていないと決めない場合は、控えも監査も動かさない。
    function stillWaiting(worldId) {
      const before = stateProperty();
      const audits = auditOf('FREEE_BANK_END').length;
      assert.equal(plainCall('freeeBankStatus_', [worldId]).phase, 'WAITING');
      assert.equal(stateProperty(), before, '控えが変わった');
      assert.equal(auditOf('FREEE_BANK_END').length, audits, '監査が増えた');
    }

    id = notDeliveredWorld({writtenAt: iso(NOW + 719000)});
    stillWaiting(id);

    id = notDeliveredWorld({busy: {requestId: uuid(181), kind: 'run'}});
    stillWaiting(id);

    id = notDeliveredWorld({recent: [{requestId: uuid(180), state: 'RECEIVED'}]});
    stillWaiting(id);

    id = notDeliveredWorld({workerId: uuid(182)});
    stillWaiting(id);

    // 合図が壊れていて読めない（無い、ではない）→ WAITING のまま。
    id = notDeliveredWorld({}, undefined, '{broken');
    stillWaiting(id);

    // 状態のファイルが壊れている（無い、ではない）→ NOT_DELIVERED にしない。
    id = notDeliveredWorld({}, '{broken');
    const brokenBefore = stateProperty();
    const brokenAudits = auditOf('FREEE_BANK_END').length;
    assert.notEqual(plainCall('freeeBankStatus_', [id]).phase, 'NOT_DELIVERED');
    assert.equal(stateProperty(), brokenBefore, '控えが変わった');
    assert.equal(auditOf('FREEE_BANK_END').length, brokenAudits, '監査が増えた');
  });

  test('fb 27b: 状態ファイルのごみ箱が確かめられないときは UNKNOWN（NOT_DELIVERED にしない）', () => {
    const id = uuid(184);
    setup();
    setStateObject(activeState(id, 'plan', {active: {
      requestId: id, token: uuid(500), kind: 'plan', all: true, managementId: null,
      planId: null, maxRows: null, createdAt: iso(NOW)}}));
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1,
      {writtenAt: iso(NOW + 720000)})));
    const statusId = placeFile(STATUS, id + '.json',
      JSON.stringify(statusDocFor(id, 'RUNNING', {writtenAt: iso(NOW)})));
    // 一覧の走査では 1 回目（false）、freeeBankReadJson_ の 2 回目で投げる。
    gas.stubs.setFileIsTrashedFailure(statusId, 2);
    setClock(NOW + 720000);
    const before = stateProperty();
    const audits = auditOf('FREEE_BANK_END').length;
    const status = plainCall('freeeBankStatus_', [id]);
    assert.equal(status.phase, 'UNKNOWN');
    assert.equal(stateProperty(), before, '控えが変わった');
    assert.equal(auditOf('FREEE_BANK_END').length, audits, '監査が増えた');
  });

  // =========================================================================
  // fb 28: 一覧
  // =========================================================================
  test('fb 28: 一覧は lastRun の requestId を落とし、閉じた後の控えで current を決める', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc({
      customers: [customerDoc({lastRun: {requestId: uuid(190), finishedAt: iso(NOW), registered: 2}})]
    })));
    let overview = plainCall('freeeBankOverview_', []);
    assert.equal(overview.ok, true);
    assert.equal(overview.customers.state, 'OK');
    assert.deepEqual(Object.keys(overview.customers.list[0].lastRun), ['finishedAt', 'registered']);

    setup();
    makeAlive(NOW);
    overview = plainCall('freeeBankOverview_', []);
    assert.equal(overview.customers.state, 'MISSING');

    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', '{broken');
    overview = plainCall('freeeBankOverview_', []);
    assert.equal(overview.customers.state, 'UNREADABLE');

    setup();
    makeAlive(NOW);
    const id = uuid(191);
    setStateObject(activeState(id, 'run'));
    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'DONE', {result: resultDoc()})));
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc({basedOnRequestId: id})));
    overview = plainCall('freeeBankOverview_', []);
    assert.equal(overview.active.phase, 'DONE');
    assert.equal(readStateObject().active, null);
    assert.equal(overview.customers.current, true);
  });

  // =========================================================================
  // fb 29: 運用関数
  // =========================================================================
  test('fb 29a: prepare は見るだけで、apply は監査の後に 2 つのプロパティを書く', () => {
    setup({noProperties: true});
    gas.stubs.resetPropertyCallCounts();
    let result = plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, false]);
    assert.equal(result.ok, true);
    assert.equal(result.action, 'SET');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);

    result = plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, true]);
    assert.equal(result.ok, true);
    assert.equal(result.action, 'SET');
    const writes = gas.stubs.getPropertyWrites();
    assert.equal(writes.length, 2);
    assert.equal(auditOf('FREEE_BANK_PREPARE').length, 1);
    const text = JSON.stringify(result) + String(auditOf('FREEE_BANK_PREPARE')[0][10]);
    assert.ok(text.indexOf(QUEUE) < 0, '返事か監査にフォルダ ID がある');

    setup();
    gas.stubs.resetPropertyCallCounts();
    result = plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, true]);
    assert.equal(result.action, 'ALREADY_SET');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);

    setup({duplicateQueue: true});
    result = plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, false]);
    assert.equal(result.ok, false);
  });

  test('fb 29b: closeActive は依頼ファイルを残し、sweep は 90 日より古いものだけを片付ける', () => {
    setup();
    const id = uuid(200);
    setStateObject(oldActiveState(id, 'run'));
    gas.stubs.resetPropertyCallCounts();
    const requestId = placeFile(REQUESTS, id + '.json',
      JSON.stringify({v: 1, requestId: id, createdAt: iso(NOW - 3 * 24 * 3600 * 1000)}));
    let result = plainCall('opsFreeeBankCloseActive', [id, false]);
    assert.equal(result.ok, true);
    assert.equal(result.active.requestId, id);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    result = plainCall('opsFreeeBankCloseActive', [id, true]);
    assert.equal(result.applied, true);
    assert.equal(result.closed.requestId, id);
    assert.equal(readStateObject().active, null);
    assert.equal(readStateObject().recent[0].closed, 'OPS');
    assert.equal(gas.stubs.getFile(requestId).isTrashed(), false, '依頼ファイルを消した');
    assert.equal(auditOf('FREEE_BANK_END').length, 1);

    // sweep
    setup();
    const oldDone = uuid(210);
    const newDone = uuid(211);
    const activeId = uuid(212);
    const oldMissing = uuid(213);
    const newMissing = uuid(214);
    placeFile(REQUESTS, oldDone + '.json', JSON.stringify({v: 1, requestId: oldDone, createdAt: DATE_OLD}));
    placeFile(REQUESTS, newDone + '.json', JSON.stringify({v: 1, requestId: newDone, createdAt: iso(NOW)}));
    placeFile(REQUESTS, activeId + '.json', JSON.stringify({v: 1, requestId: activeId, createdAt: DATE_OLD}));
    placeFile(REQUESTS, oldMissing + '.json', JSON.stringify({v: 1, requestId: oldMissing, createdAt: DATE_OLD}));
    placeFile(REQUESTS, newMissing + '.json', JSON.stringify({v: 1, requestId: newMissing, createdAt: iso(NOW)}));
    placeFile(STATUS, oldDone + '.json', JSON.stringify(statusDocFor(oldDone, 'DONE',
      {finishedAt: DATE_OLD, result: resultDoc()})));
    placeFile(STATUS, newDone + '.json', JSON.stringify(statusDocFor(newDone, 'DONE',
      {finishedAt: iso(NOW - 1000), result: resultDoc()})));
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    placeFile(WORKER_DIR, 'heartbeat.json', JSON.stringify(heartbeatDoc(1)));
    setStateObject(activeState(activeId, 'run'));

    result = plainCall('opsFreeeBankSweep', [false]);
    assert.equal(result.ok, true);
    assert.equal(result.count, 2);
    assert.equal(gas.stubs.getFile(folderFiles(REQUESTS).find((file) => file.getName() === oldDone + '.json').getId()).isTrashed(), false);

    result = plainCall('opsFreeeBankSweep', [true]);
    assert.equal(result.applied, true);
    function byName(name) { return folderFiles(REQUESTS).find((file) => file.getName() === name); }
    assert.equal(byName(oldDone + '.json').isTrashed(), true);
    assert.equal(byName(oldMissing + '.json').isTrashed(), true);
    assert.equal(byName(newDone + '.json').isTrashed(), false);
    assert.equal(byName(activeId + '.json').isTrashed(), false);
    assert.equal(byName(newMissing + '.json').isTrashed(), false);
    assert.equal(folderFiles(STATUS).find((file) => file.getName() === oldDone + '.json').isTrashed(), true);
    assert.equal(folderFiles(STATE_DIR).length, 1);
    assert.equal(folderFiles(WORKER_DIR).length, 1);
    assert.equal(auditOf('FREEE_BANK_SWEEP').length, 1);
  });

  test('fb 29c: prepare の CHANGE は動いている依頼があれば書かず、監査はプロパティより先', () => {
    const WORKER2 = '11111111-2222-3333-4444-555555555556';
    function addSecondWorker() {
      gas.stubs.createFolder('fbStateDir0000002', {name: WORKER2, parentId: STATE_ROOT,
        ownerEmail: OWNER});
      gas.stubs.createFolder('fbWorkerDir0000002', {name: WORKER2, parentId: WORKER_ROOT,
        ownerEmail: OWNER});
    }

    setup();
    addSecondWorker();
    setStateObject(activeState(uuid(220), 'run'));
    gas.stubs.resetPropertyCallCounts();
    let result = plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER2, true]);
    assert.equal(result.ok, false);
    assert.equal(result.action, 'CHANGE');
    assert.ok(result.missing.indexOf('ACTIVE') >= 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0, '動いている依頼があるのに書いた');
    assert.equal(auditOf('FREEE_BANK_PREPARE').length, 0);

    setup();
    addSecondWorker();
    gas.stubs.resetPropertyCallCounts();
    let writesAtAudit = null;
    let auditCalls = 0;
    const originalAudit = gas.context.appendAuditRowsUnlocked_;
    gas.context.appendAuditRowsUnlocked_ = function() {
      writesAtAudit = gas.stubs.getPropertyWrites().length;
      auditCalls += 1;
      return originalAudit.apply(null, arguments);
    };
    try {
      result = plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER2, true]);
    } finally {
      gas.context.appendAuditRowsUnlocked_ = originalAudit;
    }
    assert.equal(result.ok, true);
    assert.equal(result.action, 'CHANGE');
    assert.equal(auditCalls, 1);
    assert.equal(writesAtAudit, 0, '監査より先にプロパティを書いた');
    assert.equal(gas.stubs.getPropertyWrites().length, 2);
    assert.equal(auditOf('FREEE_BANK_PREPARE').length, 1);
  });

  test('fb 29d: closeActive の見るだけは監査を書かず、check は ID も名前も返さない', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    const id = uuid(221);
    setStateObject(activeState(id, 'run'));
    gas.stubs.resetPropertyCallCounts();
    const result = plainCall('opsFreeeBankCloseActive', [id, false]);
    assert.equal(result.applied, false);
    assert.equal(result.active.requestId, id);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditOf('FREEE_BANK_END').length, 0, '見るだけで監査を書いた');

    const check = plainCall('opsFreeeBankCheck', []);
    const text = JSON.stringify(check);
    [QUEUE, REQUESTS, STATUS, STATE_ROOT, STATE_DIR, WORKER_ROOT, WORKER_DIR, WORKER, OWNER,
      CUSTOMER_NAME].forEach((value) => {
      assert.ok(text.indexOf(value) < 0, 'check の返事に ' + value + ' がある');
    });
  });

  test('fb 29e: 運用の 4 つはオーナー以外を拒否し、何も書かない', () => {
    setup();
    const activeId = uuid(240);
    setStateObject(activeState(activeId, 'run'));
    const oldId = uuid(241);
    const oldRequestId = placeFile(REQUESTS, oldId + '.json',
      JSON.stringify({v: 1, requestId: oldId, createdAt: DATE_OLD}));
    placeFile(STATUS, oldId + '.json', JSON.stringify(statusDocFor(oldId, 'DONE',
      {finishedAt: DATE_OLD, result: resultDoc()})));
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.setActiveUser(OTHER);

    const calls = [
      () => gas.call('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, true]),
      () => gas.call('opsFreeeBankCheck', []),
      () => gas.call('opsFreeeBankCloseActive', [activeId, true]),
      () => gas.call('opsFreeeBankSweep', [true])
    ];
    calls.forEach((call) => {
      let thrown = null;
      try { call(); } catch (error) { thrown = error; }
      assert.ok(thrown, '拒否されていない');
      assert.equal(thrown.name, 'AuthorizationError');
    });
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditRows().filter((row) => String(row[2]).indexOf('FREEE_BANK_') === 0).length, 0,
      '拒否されたのに監査を書いた');
    assert.equal(gas.stubs.getFile(oldRequestId).isTrashed(), false, '拒否されたのに消した');
    assert.equal(readStateObject().active.requestId, activeId);
  });

  test('fb 29f: apply の prepare と sweep はロックが取れなければ何も書かない', () => {
    setup({noProperties: true});
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.getScriptLock().setTryLockResults([false]);
    let thrown = null;
    try { gas.call('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, true]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    assert.equal(thrown.code, 'LEASE_CONFLICT');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditOf('FREEE_BANK_PREPARE').length, 0);

    setup();
    const oldDone = uuid(250);
    const requestFileId = placeFile(REQUESTS, oldDone + '.json',
      JSON.stringify({v: 1, requestId: oldDone, createdAt: DATE_OLD}));
    placeFile(STATUS, oldDone + '.json', JSON.stringify(statusDocFor(oldDone, 'DONE',
      {finishedAt: DATE_OLD, result: resultDoc()})));
    gas.stubs.resetPropertyCallCounts();
    gas.stubs.getScriptLock().setTryLockResults([false]);
    thrown = null;
    try { gas.call('opsFreeeBankSweep', [true]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    assert.equal(thrown.code, 'LEASE_CONFLICT');
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
    assert.equal(auditOf('FREEE_BANK_SWEEP').length, 0);
    assert.equal(gas.stubs.getFile(requestFileId).isTrashed(), false);
  });

  test('fb 29g: 依頼の中身の workerId はフォルダを確かめたときの ID を使う', () => {
    const WORKER2 = '11111111-2222-3333-4444-555555555556';
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    const original = gas.context.freeeBankCustomers_;
    gas.context.freeeBankCustomers_ = function() {
      const result = original.apply(null, arguments);
      gas.context.PropertiesService.getScriptProperties()
        .setProperty('FREEE_BANK_WORKER_ID', WORKER2);
      return result;
    };
    let result;
    try {
      result = enqueue(runRequest(251, 1));
    } finally {
      gas.context.freeeBankCustomers_ = original;
    }
    assert.equal(result.ok, true);
    const body = JSON.parse(fileText(requestFiles()[0]));
    assert.equal(body.workerId, WORKER, '途中で変わった ID を依頼に書いた');
  });

  test('fb 29h: closeActive は見せた ID だけを閉じ、若い依頼は閉じず、終わりは WORKER に任せる', () => {
    // 見せた ID と違えば何もしない。
    setup();
    const id = uuid(260);
    setStateObject(oldActiveState(id, 'run'));
    gas.stubs.resetPropertyCallCounts();
    const before = stateProperty();
    let result = plainCall('opsFreeeBankCloseActive', [uuid(261), true]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'ACTIVE_CHANGED');
    assert.equal(stateProperty(), before);
    assert.equal(auditOf('FREEE_BANK_END').length, 0);

    // 12 分より若い依頼は閉じない。
    setup();
    const young = uuid(262);
    setStateObject(activeState(young, 'run'));
    gas.stubs.resetPropertyCallCounts();
    result = plainCall('opsFreeeBankCloseActive', [young, true]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'TOO_EARLY');
    assert.equal(readStateObject().active.requestId, young);
    assert.equal(auditOf('FREEE_BANK_END').length, 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);

    // 状態が DONE なら、OPS ではなく見張り役の終わりとして閉じる。
    setup();
    const done = uuid(263);
    setStateObject(oldActiveState(done, 'run'));
    placeFile(STATUS, done + '.json', JSON.stringify(statusDocFor(done, 'DONE', {result: resultDoc()})));
    result = plainCall('opsFreeeBankCloseActive', [done, true]);
    assert.equal(result.ok, true);
    assert.equal(result.applied, false);
    assert.equal(result.settled, 'DONE');
    assert.equal(readStateObject().active, null);
    assert.equal(readStateObject().lastWorkerEnded, done);
    const workerRows = auditOf('FREEE_BANK_END');
    assert.equal(workerRows.length, 1);
    assert.equal(String(workerRows[0][11]), 'WORKER');

    // 状態が壊れたままの古い依頼は OPS で閉じ、依頼ファイルは消さない。
    setup();
    const stuck = uuid(264);
    setStateObject(oldActiveState(stuck, 'run'));
    const requestFileId = placeFile(REQUESTS, stuck + '.json',
      JSON.stringify({v: 1, requestId: stuck, createdAt: iso(NOW - 800000)}));
    placeFile(STATUS, stuck + '.json', '{broken');
    result = plainCall('opsFreeeBankCloseActive', [stuck, true]);
    assert.equal(result.ok, true);
    assert.equal(result.applied, true);
    assert.deepEqual(plain(result.closed), {requestId: stuck, kind: 'run'});
    assert.equal(readStateObject().active, null);
    assert.equal(readStateObject().recent[0].closed, 'OPS');
    const opsRows = auditOf('FREEE_BANK_END');
    assert.equal(opsRows.length, 1);
    assert.equal(String(opsRows[0][11]), 'OPS');
    assert.equal(gas.stubs.getFile(requestFileId).isTrashed(), false, '依頼ファイルを消した');
  });

  test('fb 29i: check は終わりを見つけても控えを書かない', () => {
    setup();
    makeAlive(NOW);
    const id = uuid(265);
    setStateObject(activeState(id, 'run'));
    placeFile(STATUS, id + '.json', JSON.stringify(statusDocFor(id, 'DONE', {result: resultDoc()})));
    gas.stubs.resetPropertyCallCounts();
    const check = plainCall('opsFreeeBankCheck', []);
    assert.equal(check.active, 'DONE');
    assert.equal(readStateObject().active.requestId, id, '控えを閉じた');
    assert.equal(auditOf('FREEE_BANK_END').length, 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
  });

  test('fb 29j: closeActive は閉じかけ・動いている依頼を OPS で閉じない', () => {
    // (a) 終わりの監査は書けたが控えが書けない → SETTLE_PENDING。
    setup();
    const doneId = uuid(270);
    setStateObject(oldActiveState(doneId, 'run'));
    placeFile(STATUS, doneId + '.json',
      JSON.stringify(statusDocFor(doneId, 'DONE', {result: resultDoc()})));
    const original = gas.context.freeeBankStateWrite_;
    gas.context.freeeBankStateWrite_ = function() {
      throw new Error('state down');
    };
    let result;
    try {
      result = plainCall('opsFreeeBankCloseActive', [doneId, true]);
    } finally {
      gas.context.freeeBankStateWrite_ = original;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'SETTLE_PENDING');
    const endRows = auditOf('FREEE_BANK_END');
    assert.equal(endRows.filter((row) => String(row[11]) === 'WORKER').length, 1);
    assert.equal(endRows.filter((row) => String(row[11]) === 'OPS').length, 0, 'OPS で閉じた');
    assert.equal(readStateObject().active.requestId, doneId);

    // (b) 読めて動いている RUNNING は閉じない。
    setup();
    const runningId = uuid(271);
    setStateObject(oldActiveState(runningId, 'run'));
    placeFile(STATUS, runningId + '.json',
      JSON.stringify(statusDocFor(runningId, 'RUNNING', {writtenAt: iso(NOW)})));
    gas.stubs.resetPropertyCallCounts();
    const before = stateProperty();
    result = plainCall('opsFreeeBankCloseActive', [runningId, true]);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'STILL_RUNNING');
    assert.equal(result.phase, 'RUNNING');
    assert.equal(stateProperty(), before);
    assert.equal(auditOf('FREEE_BANK_END').length, 0);
    assert.equal(gas.stubs.getPropertyWrites().length, 0);
  });

  test('fb 29k: sweep はロックを外してからごみ箱へ入れ、監査はその前', () => {
    setup();
    const oldDone = uuid(280);
    placeFile(REQUESTS, oldDone + '.json',
      JSON.stringify({v: 1, requestId: oldDone, createdAt: DATE_OLD}));
    placeFile(STATUS, oldDone + '.json', JSON.stringify(statusDocFor(oldDone, 'DONE',
      {finishedAt: DATE_OLD, result: resultDoc()})));
    const lock = gas.stubs.getScriptLock();
    const events = [];
    const originalAudit = gas.context.appendAuditRowsUnlocked_;
    gas.context.appendAuditRowsUnlocked_ = function() {
      events.push('audit');
      return originalAudit.apply(null, arguments);
    };
    gas.stubs.onDriveOp(function(op) {
      if (op.op === 'trashFile') events.push('trash:' + String(lock.locked));
    });
    let result;
    try {
      result = plainCall('opsFreeeBankSweep', [true]);
    } finally {
      gas.context.appendAuditRowsUnlocked_ = originalAudit;
    }
    assert.equal(result.ok, true);
    assert.equal(result.count, 1);
    assert.equal(events[0], 'audit', '監査がごみ箱より後');
    assert.equal(events.indexOf('trash:true'), -1, 'ロックを持ったままごみ箱へ入れた');
    assert.ok(events.indexOf('trash:false') > 0);
  });

  test('fb 29l: ロックを待つ間に action が変わったら prepare は何も書かない', () => {
    setup({noProperties: true});
    const OTHER_QUEUE = 'fbOtherQueue0001';
    const OTHER_WORKER = '11111111-2222-3333-4444-555555555557';
    gas.stubs.resetPropertyCallCounts();
    const originalLock = gas.context.withScriptLock_;
    gas.context.withScriptLock_ = function(callback) {
      const writer = gas.context.PropertiesService.getScriptProperties();
      writer.setProperty('FREEE_BANK_QUEUE_FOLDER_ID', OTHER_QUEUE);
      writer.setProperty('FREEE_BANK_WORKER_ID', OTHER_WORKER);
      return originalLock.call(null, callback);
    };
    let result;
    try {
      result = plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, true]);
    } finally {
      gas.context.withScriptLock_ = originalLock;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, 'ACTION_CHANGED');
    assert.equal(result.action, 'CHANGE');
    assert.equal(auditOf('FREEE_BANK_PREPARE').length, 0);
    const properties = gas.context.PropertiesService.getScriptProperties();
    assert.equal(properties.getProperty('FREEE_BANK_QUEUE_FOLDER_ID'), OTHER_QUEUE);
    assert.equal(properties.getProperty('FREEE_BANK_WORKER_ID'), OTHER_WORKER);
    assert.equal(gas.stubs.getPropertyWrites().length, 2);
  });

  // =========================================================================
  // fb 30: 静的
  // =========================================================================
  test('fb 30: 68 は外部へ通信せず、見張り役の 3 つのフォルダへ書かない', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '68_FreeeBank.gs'), 'utf8');
    assert.equal(source.indexOf('UrlFetchApp'), -1);
    assert.equal(source.indexOf('freee.co.jp'), -1);
    assert.equal(source.indexOf('getLastUpdated'), -1);
    assert.equal(source.indexOf('setContent'), -1);
    assert.equal(source.indexOf('setName'), -1);
    assert.equal((source.match(/createFile/g) || []).length, 1, 'createFile が 1 か所でない');
    const sweepIndex = source.indexOf('function opsFreeeBankSweep');
    assert.ok(sweepIndex > 0);
    assert.equal((source.slice(0, sweepIndex).match(/setTrashed/g) || []).length, 0,
      '掃除の外でごみ箱へ入れている');
    assert.ok((source.slice(sweepIndex).match(/setTrashed/g) || []).length > 0);
  });

  // =========================================================================
  // fb 31: G10
  // =========================================================================
  test('fb 31: 返事・ログ・例外にフォルダ ID・見張り役の ID・メールを出さない', () => {
    setup();
    makeAlive(NOW);
    placeFile(STATE_DIR, 'customers.json', JSON.stringify(customersDoc()));
    const outputs = [];
    outputs.push(JSON.stringify(plainCall('webAppFreeeBankOverview', [])));
    outputs.push(JSON.stringify(plainCall('opsFreeeBankCheck', [])));
    outputs.push(JSON.stringify(plainCall('opsFreeeBankPrepare', ['口座明細の受け渡し', WORKER, false])));
    const start = plainCall('webAppFreeeBankStart', [planRequest(230, true, null)]);
    outputs.push(JSON.stringify(start));
    outputs.push(JSON.stringify(plainCall('webAppFreeeBankStatus', [start.requestId])));
    outputs.push(JSON.stringify(plainCall('opsFreeeBankCloseActive', [uuid(289), false])));
    outputs.push(JSON.stringify(plainCall('opsFreeeBankSweep', [false])));
    outputs.push(gas.stubs.getLogs().join('\n'));

    const forbidden = [QUEUE, REQUESTS, STATUS, STATE_DIR, WORKER_DIR, WORKER, OWNER];
    outputs.forEach((text) => {
      forbidden.forEach((value) => {
        assert.ok(text.indexOf(value) < 0, '出力に ' + value + ' がある: ' + text.slice(0, 200));
      });
    });
    // 事業所名は画面への返事にだけ出し、ログと監査には出さない。
    assert.ok(gas.stubs.getLogs().join('\n').indexOf(CUSTOMER_NAME) < 0);
    assert.ok(auditRows().map((row) => row.join('\u0001')).join('\u0001').indexOf(CUSTOMER_NAME) < 0);

    gas.stubs.getScriptLock().setTryLockResults([false]);
    let thrown = null;
    try { gas.call('freeeBankEnqueue_', [planRequest(231, true, null)]); } catch (error) { thrown = error; }
    assert.ok(thrown);
    const message = String(thrown.message || '');
    forbidden.forEach((value) => {
      assert.ok(message.indexOf(value) < 0, '例外に ' + value + ' がある');
    });

    // 監査は actor 列ではなく after 列に禁止値を出さない（actor は利用者のメール）。
    auditRows().forEach((row) => {
      const afterText = String(row[10]);
      forbidden.forEach((value) => {
        assert.ok(afterText.indexOf(value) < 0, '監査 after に ' + value + ' がある');
      });
    });

    // オーナー以外の 3 つの入口。例外の文と Logger にも出さない。
    gas.stubs.setActiveUser(OTHER);
    [
      () => gas.call('webAppFreeeBankOverview', []),
      () => gas.call('webAppFreeeBankStart', [planRequest(232, true, null)]),
      () => gas.call('webAppFreeeBankStatus', [uuid(233)])
    ].forEach((call) => {
      let denied = null;
      try { call(); } catch (error) { denied = error; }
      assert.ok(denied, 'オーナー以外が拒否されていない');
      const text = String(denied.message || '');
      forbidden.forEach((value) => {
        assert.ok(text.indexOf(value) < 0, '例外に ' + value + ' がある: ' + text);
      });
    });
    const logs = gas.stubs.getLogs().join('\n');
    forbidden.forEach((value) => {
      assert.ok(logs.indexOf(value) < 0, 'ログに ' + value + ' がある');
    });
  });
};
