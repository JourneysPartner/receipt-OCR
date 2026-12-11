'use strict';

/**
 * 口座明細（freee）の画面（仕様 `work/.tmp-spec_freee_bank.md` §5 の fbui 1〜34）。
 * 値はすべて架空。本番の ID・名前・メールアドレスは書かない。
 */
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {browserWorld} = require('./kw26-ui-helpers');
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };

module.exports = ({test, assert}) => {
  function asyncTest(name, fn) {
    if (process.argv[2] === '--case') { if (process.argv[3] === name) test(name, fn); }
    else test(name, () => assert.match(execFileSync(process.execPath, [__filename, '--case', name],
      {encoding: 'utf8', timeout: 30000}), /^CASE_DONE$/m));
  }

  const REQUEST_ID = '0b7f6a52-0d5c-4a41-8c2f-6a1f2b3c4d5e';
  const OTHER_ID = '1c8e7b63-1e6d-4b52-9d30-7b2a3c4d5e6f';
  const EPOCH = '2d9f8c74-2f7e-4c63-ae41-8c3b4d5e6f70';
  const SHA = 'a'.repeat(64);
  const PLAN_ID = '2026-12-01_0900';
  const STARTED = '2026-12-01T09:00:00.000Z';
  const FINISHED = '2026-12-01T09:20:00.000Z';
  const NOW = Date.parse('2026-12-11T09:00:00.000Z');
  const EVIL = '<img src=x onerror=alert(1)>';

  const CUSTOMERS = [
    {customerId: 'XX9001', customerName: '架空 一郎', canImport: true,
      cash: {registered: false, state: ''}},
    {customerId: 'XX9002', customerName: '架空 花子', cashOnly: true,
      cash: {registered: true, state: ''}}
  ];

  function bootstrapReply(overrides) {
    return Object.assign({
      actor: 'owner@example.invalid',
      isOwner: true,
      version: 'v-fake',
      importLanes: 1,
      maxFilesPerImport: 6,
      customers: plain(CUSTOMERS),
      freeeBank: {configured: true}
    }, overrides || {});
  }

  function planOf(overrides) {
    return Object.assign({
      planId: PLAN_ID,
      sha256: SHA,
      createdAt: STARTED,
      state: 'done',
      reasonCode: null,
      accounts: 2,
      rows: {keep: 5, karibarai: 2, stop: 0}
    }, overrides || {});
  }

  function rowOf(overrides) {
    return Object.assign({
      managementId: 'XX9001',
      name: '架空 一郎',
      plan: planOf(),
      remaining: {keep: 5, karibarai: 2},
      notFound: 0,
      open: 0,
      lastRun: null
    }, overrides || {});
  }

  function overviewReply(overrides) {
    return Object.assign({
      ok: true,
      worker: {state: 'ALIVE', lastSeenAt: STARTED, busy: false},
      customers: {state: 'OK', current: true, epoch: EPOCH, seq: 5, writtenAt: STARTED,
        list: [rowOf()]},
      active: null
    }, overrides || {});
  }

  function statusReply(overrides) {
    return Object.assign({
      requestId: REQUEST_ID,
      kind: 'run',
      all: false,
      managementId: 'XX9001',
      phase: 'RECEIVED',
      code: null,
      overdue: false,
      startedAt: STARTED,
      finishedAt: null,
      progress: null,
      result: null,
      worker: null
    }, overrides || {});
  }

  function resultOf(overrides) {
    return Object.assign({
      registered: 3,
      notRun: 4,
      alreadyDone: 1,
      notFound: 2,
      companies: {done: 2, stopped: 1, failed: 1, notInFreee: 3},
      rows: {keep: 5, karibarai: 2, stop: 0},
      open: []
    }, overrides || {});
  }

  function clockOf(iso) {
    const date = new Date(Date.parse(iso));
    return String(date.getHours()).padStart(2, '0') + ':' +
      String(date.getMinutes()).padStart(2, '0');
  }

  function panelDate(iso) {
    const date = new Date(Date.parse(iso));
    return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + clockOf(iso);
  }

  function response(value, fallback) {
    if (value === undefined) return plain(fallback);
    return typeof value === 'function' ? value : plain(value);
  }

  function world(options) {
    const opts = options || {};
    const responses = Object.assign({
      webAppBootstrap: response(opts.bootstrap, bootstrapReply()),
      webAppFreeeBankOverview: response(opts.overview, overviewReply()),
      webAppFreeeBankStart: response(opts.start, {ok: true, requestId: REQUEST_ID, duplicate: false}),
      webAppFreeeBankStatus: response(opts.status, statusReply()),
      webAppRegistrationStart: {ready: false, missing: [], customerFolders: []}
    }, opts.responses || {});
    const w = browserWorld(responses, Object.assign({clock: true, now: NOW}, opts.browser || {}));
    const steps = new w.Node('div');
    steps.className = 'steps';
    w.root.appendChild(steps);
    const workspace = new w.Node('main');
    workspace.className = 'workspace';
    w.root.appendChild(workspace);
    w.stepsNode = steps;
    w.workspaceNode = workspace;
    w.responses = responses;
    w.callsOf = (name) => w.calls.filter((call) => call.name === name);
    w.callNames = () => w.calls.map((call) => call.name);
    w.notice = () => w.ids.notice.textContent;
    w.open = async () => {
      w.ids['nav-freee'].fire('click');
      await tick();
      await tick();
    };
    w.close = async () => {
      w.ids['nav-import'].fire('click');
      await tick();
    };
    w.rows = () => w.ids['freee-rows'].children.filter((node) =>
      node.tagName === 'TR' && node.className.indexOf('freee-open-warning') < 0);
    w.rowOf = (managementId) => w.rows().filter((node) =>
      node.textContent.indexOf(managementId) >= 0)[0] || null;
    w.buttonsIn = (node) => descendants(node, []).filter((child) => child.tagName === 'BUTTON');
    w.rowButton = (managementId, text) => {
      const row = w.rowOf(managementId);
      if (!row) return null;
      return w.buttonsIn(row).filter((button) => button.textContent === text)[0] || null;
    };
    w.bannerButton = (text) => w.buttonsIn(w.ids['freee-banner']).filter((button) =>
      button.textContent === text)[0] || null;
    w.bannerText = () => {
      const box = w.ids['freee-banner'].children[0];
      return box && box.children[0] ? box.children[0].textContent : '';
    };
    w.submitDialog = async () => {
      w.ids['freee-confirm-submit'].fire('click');
      await tick();
      await tick();
      await tick();
    };
    w.endDirect = (reply) => {
      w.ui.freeeFinish(Object.assign({
        requestId: REQUEST_ID,
        kind: 'run',
        all: false,
        managementId: 'XX9001'
      }, reply, {requestId: REQUEST_ID}), true);
    };
    w.startCalls = () => w.callsOf('webAppFreeeBankStart');
    w.overviewCalls = () => w.callsOf('webAppFreeeBankOverview');
    w.statusCalls = () => w.callsOf('webAppFreeeBankStatus');
    w.ui.bootstrap();
    return w;
  }

  function descendants(node, out) {
    node.children.forEach((child) => { out.push(child); descendants(child, out); });
    return out;
  }

  function tagsIn(w, node) {
    return descendants(node, []).filter((child) => child.tagName === 'IMG' ||
      child.tagName === 'SCRIPT');
  }

  // fbui 1
  asyncTest('fbui 1: freeeBank の無い bootstrap と、オーナーでない configured は今までどおり', async () => {
    const plainBootstrap = bootstrapReply();
    delete plainBootstrap.freeeBank;
    const none = world({bootstrap: plainBootstrap});
    await tick();
    assert.equal(none.ids['nav-freee'].hidden, true);
    assert.equal(none.overviewCalls().length, 0);
    assert.equal(none.ids['freee-banner'].hidden, true);
    assert.equal(none.ids['freee-banner'].children.length, 0);
    assert.equal(none.buttonsIn(none.ids['freee-panel']).length, 0);
    assert.deepEqual(none.callNames(), ['webAppBootstrap']);

    const notOwner = world({bootstrap: bootstrapReply({isOwner: false})});
    await tick();
    assert.equal(notOwner.ids['nav-freee'].hidden, true);
    assert.equal(notOwner.overviewCalls().length, 0);
    assert.equal(notOwner.ids['freee-banner'].hidden, true);
    assert.equal(notOwner.ids['freee-banner'].children.length, 0);
    assert.equal(notOwner.buttonsIn(notOwner.ids['freee-panel']).length, 0);
    assert.deepEqual(notOwner.callNames(), none.callNames());
  });

  // fbui 2
  asyncTest('fbui 2: 入口と見せ方・開け閉め', async () => {
    const w = world();
    await tick();
    assert.equal(w.ids['nav-freee'].hidden, false);
    assert.equal(w.overviewCalls().length, 1);
    await w.ui.bootstrap();
    await tick();
    await tick();
    assert.equal(w.overviewCalls().length, 1);

    const selectedBefore = w.ui.state.selectedCustomerId;
    const modeBefore = w.ui.state.cashMode;
    await w.open();
    assert.equal(w.ui.state.freeeOpen, true);
    assert.equal(w.ids['freee-panel'].hidden, false);
    assert.equal(w.stepsNode.hidden, true);
    assert.equal(w.workspaceNode.hidden, true);
    assert.equal(w.ids['final-wrap'].hidden, true);
    assert.equal(w.ids['cash-panel'].hidden, true);
    assert.equal(w.ids['mode-switch'].hidden, true);
    assert.equal(w.ids['nav-freee'].className, 'active');
    assert.equal(w.ids['nav-import'].className, '');

    await w.close();
    assert.equal(w.ui.state.freeeOpen, false);
    assert.equal(w.ids['freee-panel'].hidden, true);
    assert.equal(w.ids['nav-import'].className, 'active');
    assert.equal(w.ids['nav-freee'].className, '');
    assert.equal(w.ui.state.selectedCustomerId, selectedBefore);
    assert.equal(w.ui.state.cashMode, modeBefore);

    w.ids['nav-settings'].fire('click');
    await tick();
    await tick();
    await tick();
    assert.equal(w.ui.state.settingsOpen, true);
    assert.equal(w.ids['settings-panel'].hidden, false);
    assert.equal(w.ids['freee-panel'].hidden, true);
    assert.equal(w.ids['nav-freee'].className, '');

    await w.open();
    assert.equal(w.ui.state.settingsOpen, false);
    assert.equal(w.ids['settings-panel'].hidden, true);
    assert.equal(w.ids['freee-panel'].hidden, false);
  });

  // fbui 3
  asyncTest('fbui 3: 見張り役の印と自動の読み直し', async () => {
    const states = [
      {state: 'ALIVE', text: '見張り役: 動いています'},
      {state: 'CHECKING', text: '見張り役: 確かめ中です（30 秒ほどかかります）'},
      {state: 'STOPPED',
        text: '見張り役: 止まっています。このパソコンが起動していて、Google ドライブの同期が動いているか確かめてください'},
      {state: 'CLOCK_SKEW', text: '見張り役のパソコンの時計がずれています。依頼は出せません'}
    ];
    for (const item of states) {
      const w = world({overview: overviewReply({
        worker: {state: item.state, lastSeenAt: STARTED, busy: false}
      })});
      await tick();
      await w.open();
      assert.equal(w.ids['freee-worker'].textContent,
        item.text + '（最後の合図 ' + clockOf(STARTED) + '）', item.state);
    }

    let count = 0;
    const checkingThenAlive = world({
      overview: () => {
        count += 1;
        return plain(overviewReply({
          worker: {state: count <= 2 ? 'CHECKING' : 'ALIVE', lastSeenAt: STARTED, busy: false}
        }));
      }
    });
    await tick();
    await checkingThenAlive.open();
    const afterOpen = checkingThenAlive.overviewCalls().length;
    checkingThenAlive.advance(15000);
    await tick();
    assert.equal(checkingThenAlive.overviewCalls().length, afterOpen + 1);
    checkingThenAlive.advance(15000);
    await tick();
    assert.equal(checkingThenAlive.overviewCalls().length, afterOpen + 1);

    const staying = world({overview: overviewReply({
      worker: {state: 'CHECKING', lastSeenAt: STARTED, busy: false}
    })});
    await tick();
    await staying.open();
    const before = staying.overviewCalls().length;
    for (let index = 0; index < 20; index += 1) {
      staying.advance(15000);
      await tick();
    }
    assert.equal(staying.overviewCalls().length, before + 20);
    staying.advance(15000);
    await tick();
    assert.equal(staying.overviewCalls().length, before + 20);

    const closing = world({overview: overviewReply({
      worker: {state: 'CHECKING', lastSeenAt: STARTED, busy: false}
    })});
    await tick();
    await closing.open();
    const closingBefore = closing.overviewCalls().length;
    await closing.close();
    closing.advance(15000);
    await tick();
    assert.equal(closing.overviewCalls().length, closingBefore);
  });

  // fbui 4
  asyncTest('fbui 4: 表の件数・残り・理由・札・選んでいる行・赤い帯', async () => {
    const list = [
      rowOf({managementId: 'XX9001', name: '架空 一郎', open: 0,
        lastRun: {finishedAt: FINISHED, registered: 3}}),
      rowOf({managementId: 'XX9002', name: '架空 花子', open: 1, remaining: null,
        plan: planOf({state: 'stopped', reasonCode: 'no_bank_accounts'})}),
      rowOf({managementId: 'XX9003', name: '架空 三郎', open: 0,
        plan: planOf({state: 'failed', reasonCode: 'weird_code'})}),
      rowOf({managementId: 'XX9004', name: '架空 四郎', open: 0,
        remaining: {keep: 0, karibarai: 0},
        plan: planOf({rows: {keep: 5, karibarai: 2, stop: 1}})}),
      rowOf({managementId: 'XX9005', name: '架空 五郎', open: 1,
        remaining: {keep: 2, karibarai: 1}})
    ];
    const w = world({overview: overviewReply({
      customers: {state: 'OK', current: true, epoch: EPOCH, seq: 5, writtenAt: STARTED,
        list: list}
    })});
    await tick();
    w.ui.state.selectedCustomerId = 'XX9003';
    w.ui.renderFreeePanel();

    assert.equal(w.ids['freee-table'].hidden, false);
    const rows = w.rows();
    assert.equal(rows.length, 5);
    assert.equal(rows[0].className, 'freee-row-selected');
    assert.ok(rows[0].textContent.indexOf('XX9003') >= 0);
    assert.equal(rows[1].textContent.indexOf('XX9001') >= 0, true);

    const rowOne = w.rowOf('XX9001');
    assert.ok(rowOne.textContent.indexOf('（そのまま 5・仮払金 2）') >= 0, rowOne.textContent);
    assert.ok(rowOne.textContent.indexOf('・3 件') >= 0, rowOne.textContent);
    assert.ok(rowOne.textContent.indexOf('クレカ') >= 0, rowOne.textContent);
    assert.equal(w.rowButton('XX9001', '登録').disabled, false);

    const rowTwo = w.rowOf('XX9002');
    assert.ok(rowTwo.textContent.indexOf('口座の連携なし') >= 0, rowTwo.textContent);
    const warning = w.ids['freee-rows'].children.filter((node) =>
      node.className.indexOf('freee-open-warning') >= 0)[0];
    assert.ok(warning, '赤い帯');
    assert.ok(warning.textContent.indexOf(
      '結果が分からない行が 1 件あります。freee で確かめてください（確かめた後の片付けは Claude に頼んでください）') >= 0);
    assert.equal(w.rowButton('XX9002', '登録').disabled, true);
    assert.equal(rowTwo.textContent.indexOf('クレカ'), -1);

    const rowThree = w.rowOf('XX9003');
    assert.ok(rowThree.textContent.indexOf('下見できませんでした（weird_code）') >= 0,
      rowThree.textContent);
    assert.equal(w.rowButton('XX9003', '登録').disabled, true);

    const rowFour = w.rowOf('XX9004');
    assert.ok(rowFour.textContent.indexOf('（freee で手で処理）') >= 0, rowFour.textContent);
    assert.ok(rowFour.textContent.indexOf('—') >= 0);
    assert.equal(w.rowButton('XX9004', '登録').disabled, true);
    assert.equal(w.rowButton('XX9004', '登録').title, '登録する行が残っていません');

    assert.equal(w.rowButton('XX9005', '登録').disabled, true);
    assert.equal(w.rowButton('XX9005', '登録').title, '結果が分からない行があります');
  });

  // fbui 5
  asyncTest('fbui 5: 押せる条件を 1 つずつ崩す', async () => {
    const cases = [
      {name: 'CHECKING', overview: overviewReply({
        worker: {state: 'CHECKING', lastSeenAt: STARTED, busy: false}}),
        reason: '見張り役: 確かめ中です（30 秒ほどかかります）', plan: false},
      {name: 'STOPPED', overview: overviewReply({
        worker: {state: 'STOPPED', lastSeenAt: STARTED, busy: false}}),
        reason: '見張り役: 止まっています。このパソコンが起動していて、Google ドライブの同期が動いているか確かめてください',
        plan: false},
      {name: 'CLOCK_SKEW', overview: overviewReply({
        worker: {state: 'CLOCK_SKEW', lastSeenAt: STARTED, busy: false}}),
        reason: '見張り役のパソコンの時計がずれています。依頼は出せません', plan: false},
      {name: 'busy', overview: overviewReply({
        worker: {state: 'ALIVE', lastSeenAt: STARTED, busy: true}}),
        reason: '見張り役は別の作業中です', plan: false},
      {name: 'active', overview: overviewReply({
        active: statusReply({phase: 'RUNNING', progress: null})}),
        reason: '依頼が動いています。終わるまで待ってください', plan: false},
      {name: 'notCurrent', overview: overviewReply({
        customers: {state: 'OK', current: false, epoch: EPOCH, seq: 5, writtenAt: STARTED,
          list: [rowOf()]}}),
        reason: '前の依頼の結果を反映しているところです', plan: true, run: false},
      {name: 'failed', overview: overviewReply({
        customers: {state: 'OK', current: true, epoch: EPOCH, seq: 5, writtenAt: STARTED,
          list: [rowOf({plan: planOf({state: 'failed'})})]}}),
        reason: '下見が済んでいません', plan: true, run: false},
      {name: 'nothing', overview: overviewReply({
        customers: {state: 'OK', current: true, epoch: EPOCH, seq: 5, writtenAt: STARTED,
          list: [rowOf({remaining: {keep: 0, karibarai: 0}})]}}),
        reason: '登録する行が残っていません', plan: true, run: false},
      {name: 'journals', overview: overviewReply({
        customers: {state: 'JOURNALS_UNREADABLE', current: true, epoch: EPOCH, seq: 5,
          writtenAt: STARTED, list: [rowOf()]}}),
        reason: '登録の記録が読めないため、登録はできません', plan: true, run: false}
    ];
    for (const item of cases) {
      const w = world({overview: item.overview});
      await tick();
      await w.open();
      const runExpected = item.run === undefined ? item.plan : item.run;
      assert.equal(w.ids['freee-plan-all'].disabled, !item.plan, item.name);
      assert.equal(w.rowButton('XX9001', '登録').disabled, !runExpected, item.name);
      assert.equal(w.rowButton('XX9001', '登録').title, item.reason, item.name);
      if (!item.plan) assert.equal(w.ids['freee-plan-all'].title, item.reason, item.name);
    }

    const failedLoad = world({overview: {ok: false, code: 'FREEE_BANK_NOT_READY',
      missing: ['QUEUE_FOLDER']}});
    await tick();
    await failedLoad.open();
    assert.equal(failedLoad.ids['freee-plan-all'].disabled, true);
    assert.equal(failedLoad.ids['freee-plan-all'].title,
      '一覧を読めていません。［読み直す］を押してください');
    assert.ok(failedLoad.ids['freee-problem'].textContent.indexOf(
      '足りないもの: 受け渡しフォルダの設定') >= 0, failedLoad.ids['freee-problem'].textContent);
  });

  // fbui 6
  asyncTest('fbui 6: 登録の窓と下見の窓の引数', async () => {
    const w = world();
    await tick();
    const openButton = w.rowButton('XX9001', '登録');
    assert.ok(openButton);
    openButton.fire('click');
    await tick();
    assert.equal(w.ids['freee-confirm-title'].textContent, '口座明細の登録');
    assert.ok(w.ids['freee-confirm-lines'].textContent.indexOf('架空 一郎（XX9001）') >= 0);
    assert.ok(w.ids['freee-confirm-lines'].textContent.indexOf(
      '下見の日時: ' + panelDate(STARTED)) >= 0);
    assert.ok(w.ids['freee-confirm-lines'].textContent.indexOf(
      'そのまま登録 残り 5 件・仮払金で登録 残り 2 件（止める 0 件は登録しません）') >= 0);
    assert.equal(w.ids['freee-count'].value, '7');
    assert.ok(w.ids['freee-count-note'].textContent.indexOf(
      '1〜7 件。予定表の順で、多くて 7 件を登録します。') >= 0,
      w.ids['freee-count-note'].textContent);

    const invalid = ['0', '8', '', '2.5', '-1', 'abc'];
    for (const value of invalid) {
      w.ids['freee-count'].value = value;
      w.ids['freee-count'].fire('input');
      assert.equal(w.ids['freee-confirm-submit'].disabled, true, 'count ' + value);
    }
    w.ids['freee-count'].value = '3';
    w.ids['freee-count'].fire('input');
    assert.equal(w.ids['freee-confirm-submit'].disabled, false);
    await w.submitDialog();
    const calls = w.startCalls();
    assert.equal(calls.length, 1);
    const request = plain(calls[0].args[0]);
    assert.deepEqual(Object.keys(request).sort(),
      ['count', 'kind', 'managementId', 'seen', 'token']);
    assert.equal(request.kind, 'run');
    assert.equal(request.managementId, 'XX9001');
    assert.equal(request.count, 3);
    assert.match(request.token, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.deepEqual(Object.keys(request.seen).sort(),
      ['epoch', 'karibarai', 'keep', 'planId', 'seq', 'sha256']);
    assert.deepEqual(request.seen, {
      planId: PLAN_ID, sha256: SHA, keep: 5, karibarai: 2, epoch: EPOCH, seq: 5
    });

    const allPlan = world();
    await tick();
    allPlan.ids['freee-plan-all'].fire('click');
    await tick();
    await allPlan.submitDialog();
    const allRequest = plain(allPlan.startCalls()[0].args[0]);
    assert.deepEqual(Object.keys(allRequest).sort(),
      ['all', 'kind', 'managementId', 'token']);
    assert.equal(allRequest.kind, 'plan');
    assert.equal(allRequest.all, true);
    assert.equal(allRequest.managementId, null);

    const onePlan = world();
    await tick();
    onePlan.rowButton('XX9001', '下見').fire('click');
    await tick();
    await onePlan.submitDialog();
    const oneRequest = plain(onePlan.startCalls()[0].args[0]);
    assert.deepEqual(Object.keys(oneRequest).sort(),
      ['all', 'kind', 'managementId', 'token']);
    assert.equal(oneRequest.all, false);
    assert.equal(oneRequest.managementId, 'XX9001');
  });

  // fbui 7
  asyncTest('fbui 7: 印は窓ごとに違い、失敗の後の押し直しは同じ印・同じ件数', async () => {
    const w = world();
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    const tokenOne = w.ui.state.freee.dialog.token;
    assert.match(tokenOne, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    w.ui.closeFreeeDialog();
    w.ui.openFreeeDialog('run', 'XX9001');
    const tokenTwo = w.ui.state.freee.dialog.token;
    assert.notEqual(tokenOne, tokenTwo);

    w.responses.webAppFreeeBankStart = () => { throw new Error('サーバーが落ちました'); };
    w.ids['freee-count'].value = '3';
    w.ids['freee-count'].fire('input');
    await w.submitDialog();
    const first = plain(w.startCalls()[0].args[0]);
    assert.equal(first.token, tokenTwo);
    assert.equal(first.count, 3);
    assert.ok(w.ids['freee-confirm-message'].textContent.indexOf('送れたか分かりません') >= 0);
    assert.equal(w.ui.state.freee.dialog.sending, false);
    assert.equal(w.ids['freee-count'].disabled, true);

    // 欄の値を変えても、送る依頼は変わらない。
    w.ids['freee-count'].value = '1';
    await w.submitDialog();
    const calls = w.startCalls();
    assert.equal(calls.length, 2);
    assert.deepEqual(plain(calls[1].args[0]), first);

    w.ui.closeFreeeDialog();
    await tick();
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    assert.notEqual(w.ui.state.freee.dialog.token, tokenTwo);
  });

  // fbui 8
  asyncTest('fbui 8: 開いた後に一覧が変わっても送る seen は開いたときの値', async () => {
    const w = world();
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    const overview = w.ui.state.freee.overview;
    overview.customers.seq = 99;
    overview.customers.epoch = OTHER_ID;
    overview.customers.list[0].remaining.keep = 50;
    overview.customers.list[0].plan.planId = '2026-12-02_0900';
    w.ids['freee-count'].value = '7';
    w.ids['freee-count'].fire('input');
    await w.submitDialog();
    const seen = plain(w.startCalls()[0].args[0].seen);
    assert.deepEqual(seen, {
      planId: PLAN_ID, sha256: SHA, keep: 5, karibarai: 2, epoch: EPOCH, seq: 5
    });
  });

  // fbui 9
  asyncTest('fbui 9: 古い表示の 3 つの断りは窓を閉じ、一覧を読み直して見張らない', async () => {
    for (const code of ['STALE_VIEW', 'CUSTOMERS_NOT_CURRENT', 'BAD_COUNT']) {
      const w = world({start: {ok: false, code: code}});
      await tick();
      w.ui.openFreeeDialog('run', 'XX9001');
      const before = w.overviewCalls().length;
      await w.submitDialog();
      assert.equal(w.ui.state.freee.dialog, null, code);
      assert.equal(w.ids['freee-confirm'].open, false, code);
      assert.equal(w.notice(), '表示が古くなっていました。件数を読み直しました。もう一度確かめてください',
        code);
      assert.equal(w.overviewCalls().length, before + 1, code);
      assert.equal(w.statusCalls().length, 0, code);
      assert.equal(w.ui.state.freee.active, null, code);
    }
  });

  // fbui 10
  asyncTest('fbui 10: 送った後は 15 秒ごとに状態を聞き、重ねて聞かない', async () => {
    let statusCount = 0;
    const statuses = [
      statusReply({phase: 'LOGIN_WAIT'}),
      statusReply({phase: 'RUNNING', progress: {managementId: 'XX9001', companiesDone: 1,
        companiesTotal: 2, pressed: 3, maxRows: 5}}),
      statusReply({phase: 'RUNNING', overdue: true, worker: 'STOPPED',
        progress: {managementId: 'XX9001', companiesDone: 1, companiesTotal: 2,
          pressed: 3, maxRows: 5}})
    ];
    const w = world({status: () => {
      statusCount += 1;
      if (statusCount === 1) return {defer: true};
      return plain(statuses[Math.min(statusCount - 1, statuses.length - 1)]);
    }});
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    await w.submitDialog();
    assert.equal(w.bannerText(),
      '口座明細: 依頼を送りました。見張り役が受け取るのを待っています…');

    w.advance(15000);
    await tick();
    assert.equal(w.statusCalls().length, 1);
    assert.deepEqual(plain(w.statusCalls()[0].args), [REQUEST_ID]);
    w.advance(15000);
    await tick();
    assert.equal(w.statusCalls().length, 1);
    w.pending[0].reply(plain(statuses[0]));
    await tick();
    assert.equal(w.bannerText(),
      '口座明細: このパソコンに開いた freee の窓でログインしてください（10 分で時間切れになります）');

    w.advance(15000);
    await tick();
    assert.ok(w.bannerText().indexOf(
      '架空 一郎を登録しています（3/5 件）。freee の窓を触らないでください') >= 0,
      w.bannerText());

    w.advance(15000);
    await tick();
    const text = w.bannerText();
    assert.ok(text.indexOf('長くかかっています') >= 0, text);
    assert.ok(text.indexOf('見張り役が止まっています') >= 0, text);

    let planStatus = 0;
    const planWorld = world({status: () => {
      planStatus += 1;
      return plain(statusReply({kind: 'plan', all: true, managementId: null,
        phase: 'RUNNING', progress: {managementId: null, companiesDone: 1, companiesTotal: 3,
          pressed: 0, maxRows: null}}));
    }});
    await tick();
    planWorld.ui.openFreeeDialog('plan', null);
    await planWorld.submitDialog();
    planWorld.advance(15000);
    await tick();
    assert.equal(planWorld.ids['freee-banner'].children[0].textContent,
      '口座明細: 全顧客を下見しています（1/3 社）');

    const duplicate = world({start: {ok: true, requestId: REQUEST_ID, duplicate: true}});
    await tick();
    duplicate.ui.openFreeeDialog('run', 'XX9001');
    await duplicate.submitDialog();
    assert.equal(duplicate.ids['freee-banner'].children[0].textContent,
      '口座明細: 依頼を送りました。見張り役が受け取るのを待っています…');
    duplicate.advance(15000);
    await tick();
    assert.equal(duplicate.statusCalls().length, 1);
  });

  // fbui 11
  asyncTest('fbui 11: 終わりの帯の文と見張りの停止・閉じる', async () => {
    const w = world({status: statusReply({phase: 'DONE', finishedAt: FINISHED,
      result: resultOf()})});
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    await w.submitDialog();
    assert.notEqual(w.ui.state.freee.pollTimer, null);
    const before = w.overviewCalls().length;
    w.advance(15000);
    await tick();
    assert.equal(w.bannerText(),
      '口座明細: 架空 一郎の登録が終わりました（登録 3 件）');
    assert.equal(w.ui.state.freee.pollTimer, null);
    assert.equal(w.intervals.size, 0);
    assert.equal(w.overviewCalls().length, before + 1);
    assert.equal(w.ids['freee-banner'].children[0].className, 'freee-banner-item done');

    const cases = [
      {name: 'done plan', item: {phase: 'DONE', kind: 'plan', all: true, managementId: null,
        result: resultOf()},
        text: '口座明細: 全顧客の下見が終わりました（2 社）', className: 'freee-banner-item done'},
      {name: 'partial run', item: {phase: 'PARTIAL', kind: 'run', result: resultOf()},
        text: '口座明細: 架空 一郎の登録は一部だけ終わりました（登録 3 件・見つからなかった行 2 件・未実行 4 件）',
        className: 'freee-banner-item failed'},
      {name: 'partial plan', item: {phase: 'PARTIAL', kind: 'plan', all: true, managementId: null,
        result: resultOf()},
        text: '口座明細: 下見が終わりました。読めなかった顧問先があります（完了 2・停止 1・失敗 1・freee に無い 3）',
        className: 'freee-banner-item done'},
      {name: 'stopped', item: {phase: 'STOPPED', kind: 'run', code: 'STOP_FILE', result: resultOf()},
        text: '口座明細: 架空 一郎の登録を止めました（登録 3 件）（止める合図で止めました）',
        className: 'freee-banner-item failed'},
      {name: 'failed login', item: {phase: 'FAILED', kind: 'run', code: 'LOGIN_TIMEOUT'},
        text: '口座明細: できませんでした（ログインが時間切れでした）。登録の途中だった場合は、表の「残り」で進みを確かめてください',
        className: 'freee-banner-item failed'},
      {name: 'failed child', item: {phase: 'FAILED', kind: 'run', code: 'CHILD_X'},
        text: '口座明細: できませんでした（登録のプログラムが断りました（コード: CHILD_X））。登録の途中だった場合は、表の「残り」で進みを確かめてください',
        className: 'freee-banner-item failed'},
      {name: 'interrupted', item: {phase: 'INTERRUPTED', kind: 'run', code: null},
        text: '口座明細: できませんでした。登録の途中だった場合は、表の「残り」で進みを確かめてください',
        className: 'freee-banner-item failed'},
      {name: 'expired', item: {phase: 'EXPIRED', kind: 'run'},
        text: '口座明細: 依頼は届きませんでした（登録は始まっていません）。見張り役とドライブの同期を確かめて、やり直してください',
        className: 'freee-banner-item failed'},
      {name: 'not delivered', item: {phase: 'NOT_DELIVERED', kind: 'run'},
        text: '口座明細: 依頼は届きませんでした（登録は始まっていません）。見張り役とドライブの同期を確かめて、やり直してください',
        className: 'freee-banner-item failed'},
      {name: 'rejected locked', item: {phase: 'REJECTED', kind: 'run', code: 'LOCKED'},
        text: '口座明細: 見張り役が依頼を受けませんでした（前の実行の片付けが要ります。Claude に知らせてください）。登録は始まっていません',
        className: 'freee-banner-item failed'},
      {name: 'rejected profile', item: {phase: 'REJECTED', kind: 'run', code: 'PROFILE_BUSY'},
        text: '口座明細: 見張り役が依頼を受けませんでした（freee の専用の窓が開いたままです。閉じてからやり直してください）。登録は始まっていません',
        className: 'freee-banner-item failed'},
      {name: 'rejected plan', item: {phase: 'REJECTED', kind: 'run', code: 'PLAN_NOT_CURRENT'},
        text: '口座明細: 見張り役が依頼を受けませんでした（下見をやり直してください）。登録は始まっていません',
        className: 'freee-banner-item failed'},
      {name: 'rejected unknown', item: {phase: 'REJECTED', kind: 'run', code: 'WAT'},
        text: '口座明細: 見張り役が依頼を受けませんでした（コード: WAT）。登録は始まっていません',
        className: 'freee-banner-item failed'}
    ];
    for (const item of cases) {
      const target = world();
      await tick();
      target.endDirect(item.item);
      assert.equal(target.bannerText(), item.text, item.name);
      assert.equal(target.ids['freee-banner'].children[0].className, item.className, item.name);
    }

    const unknown = world();
    await tick();
    unknown.endDirect({phase: 'UNKNOWN_RESULT', kind: 'run',
      result: resultOf({open: [{date: '2026-12-01', amount: 1200, account: EVIL}]})});
    const unknownBox = unknown.ids['freee-banner'].children[0];
    assert.equal(unknownBox.textContent,
      '口座明細: 結果が分からない行があります。freee で確かめてください（確かめて片付けるまで、架空 一郎は登録できません）' +
      '2026-12-01 1200 ' + EVIL + '×');
    assert.equal(unknownBox.className, 'freee-banner-item failed');
    assert.equal(tagsIn(unknown, unknown.ids['freee-banner']).length, 0);
    const close = unknown.bannerButton('×');
    assert.ok(close);
    close.fire('click');
    assert.equal(unknown.ids['freee-banner'].hidden, true);
    assert.equal(unknown.ids['freee-banner'].children.length, 0);

    const closedByOps = world();
    await tick();
    closedByOps.endDirect({phase: 'CLOSED_BY_OPS', kind: 'run'});
    assert.equal(closedByOps.bannerText(), '口座明細: この依頼は閉じられました');
  });

  // fbui 12
  asyncTest('fbui 12: 一覧の active から帯と見張りが始まる', async () => {
    const running = world({overview: overviewReply({
      active: statusReply({phase: 'RUNNING', progress: {managementId: 'XX9001',
        companiesDone: 1, companiesTotal: 2, pressed: 1, maxRows: 3}})
    })});
    await tick();
    assert.equal(running.ids['freee-banner'].hidden, false);
    assert.ok(running.ids['freee-banner'].children[0].textContent.indexOf(
      '架空 一郎を登録しています（1/3 件）') >= 0);
    assert.notEqual(running.ui.state.freee.pollTimer, null);

    const done = world({overview: overviewReply({
      active: statusReply({phase: 'DONE', result: resultOf()})
    })});
    await tick();
    assert.equal(done.bannerText(),
      '口座明細: 架空 一郎の登録が終わりました（登録 3 件）');
    assert.equal(done.ui.state.freee.pollTimer, null);
    assert.equal(done.overviewCalls().length, 1);
  });

  // fbui 13
  asyncTest('fbui 13: 古い一覧の返事と、依頼 ID の違う状態の返事を捨てる', async () => {
    const first = overviewReply({customers: {state: 'OK', current: true, epoch: EPOCH, seq: 1,
      writtenAt: STARTED, list: [rowOf({name: '架空 古い'})]}});
    const second = overviewReply({customers: {state: 'OK', current: true, epoch: EPOCH, seq: 2,
      writtenAt: STARTED, list: [rowOf({name: '架空 新しい'})]}});
    let firstCalls = 0;
    const w = world({overview: () => {
      firstCalls += 1;
      return firstCalls <= 2 ? {defer: true} : plain(second);
    }});
    await tick();
    w.ui.loadFreeeOverview();
    await tick();
    assert.equal(w.pending.length, 2);
    w.pending[1].reply(plain(second));
    await tick();
    w.pending[0].reply(plain(first));
    await tick();
    assert.ok(w.ids['freee-rows'].textContent.indexOf('架空 新しい') >= 0);
    assert.equal(w.ids['freee-rows'].textContent.indexOf('架空 古い'), -1);

    const statusWorld = world({status: () => ({defer: true})});
    await tick();
    statusWorld.ui.openFreeeDialog('run', 'XX9001');
    await statusWorld.submitDialog();
    statusWorld.advance(15000);
    await tick();
    assert.equal(statusWorld.pending.length, 1);
    statusWorld.pending[0].reply(plain(statusReply({
      requestId: OTHER_ID, phase: 'DONE', result: resultOf()
    })));
    await tick();
    assert.equal(statusWorld.ids['freee-banner'].children[0].textContent,
      '口座明細: 依頼を送りました。見張り役が受け取るのを待っています…');
    assert.notEqual(statusWorld.ui.state.freee.active, null);
  });

  // fbui 14
  asyncTest('fbui 14: 動いている間・送信中は押せず、送信中は閉じない', async () => {
    const active = world({overview: overviewReply({
      active: statusReply({phase: 'RUNNING', progress: null})
    })});
    await tick();
    await active.open();
    assert.equal(active.ids['freee-plan-all'].disabled, true);
    assert.equal(active.rowButton('XX9001', '下見').disabled, true);
    assert.equal(active.rowButton('XX9001', '登録').disabled, true);

    const sending = world({start: () => ({defer: true})});
    await tick();
    await sending.open();
    sending.ui.openFreeeDialog('run', 'XX9001');
    sending.ids['freee-confirm-submit'].fire('click');
    await tick();
    assert.equal(sending.ui.state.freee.dialog.sending, true);
    assert.equal(sending.ids['freee-confirm-submit'].disabled, true);
    assert.equal(sending.ids['freee-confirm-cancel'].disabled, true);
    assert.equal(sending.ids['freee-count'].disabled, true);
    sending.ui.submitFreeeDialog();
    await tick();
    assert.equal(sending.startCalls().length, 1);
    const cancelHandler = sending.ids['freee-confirm'].listeners.cancel[0];
    let prevented = false;
    cancelHandler({preventDefault() { prevented = true; }});
    assert.equal(prevented, true);
    assert.notEqual(sending.ui.state.freee.dialog, null);
    sending.ids['nav-import'].fire('click');
    await tick();
    assert.equal(sending.ui.state.freeeOpen, true);
    sending.ui.closeFreeeDialog();
    assert.notEqual(sending.ui.state.freee.dialog, null);
  });

  // fbui 15
  asyncTest('fbui 15: 6 時間で見張りを止め、読み直しで始め直し、閉じるで消す', async () => {
    let overviewCount = 0;
    const w = world({overview: () => {
      overviewCount += 1;
      if (overviewCount === 1) return plain(overviewReply());
      return plain(overviewReply({active: statusReply({phase: 'RUNNING', progress: null})}));
    }});
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    await w.submitDialog();
    w.advance(6 * 3600 * 1000 + 1);
    await tick();
    assert.equal(w.ui.state.freee.active.stalled, true);
    assert.equal(w.ui.state.freee.pollTimer, null);
    assert.equal(w.bannerText(),
      '口座明細: 長い間、状態が変わりません。［読み直す］を押してください');

    const refresh = w.bannerButton('読み直す');
    assert.ok(refresh);
    refresh.fire('click');
    await tick();
    await tick();
    assert.notEqual(w.ui.state.freee.pollTimer, null);
    assert.equal(w.ui.state.freee.active.stalled, false);
    assert.ok(w.bannerText().indexOf(
      '架空 一郎を登録しています') >= 0);

    w.advance(6 * 3600 * 1000 + 1);
    await tick();
    assert.equal(w.ui.state.freee.active.stalled, true);
    const close = w.bannerButton('×');
    assert.ok(close);
    close.fire('click');
    assert.equal(w.ids['freee-banner'].hidden, true);
    assert.equal(w.ui.state.freee.active, null);
  });

  // fbui 16
  asyncTest('fbui 16: 確かめられなかった依頼も見張り、状態で文が変わる', async () => {
    let statusCount = 0;
    const w = world({
      start: {ok: false, code: 'FREEE_BANK_START_UNCONFIRMED', requestId: REQUEST_ID},
      status: () => {
        statusCount += 1;
        if (statusCount <= 1) return plain(statusReply({phase: 'RECEIVED'}));
        return plain(statusReply({phase: 'NOT_DELIVERED', code: null}));
      }
    });
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    await w.submitDialog();
    assert.equal(w.ui.state.freee.dialog, null);
    assert.equal(w.ui.state.freee.active.requestId, REQUEST_ID);
    let text = w.bannerText();
    assert.ok(text.indexOf('確かめられませんでした') >= 0, text);
    assert.equal(text.indexOf('送りました'), -1);
    w.advance(15000);
    await tick();
    assert.equal(w.bannerText(),
      '口座明細: 受け取りました。始めています…');
    w.advance(15000);
    await tick();
    assert.equal(w.bannerText(),
      '口座明細: 依頼は届きませんでした（登録は始まっていません）。見張り役とドライブの同期を確かめて、やり直してください');
  });

  // fbui 17
  asyncTest('fbui 17: 悪い文字は文字のまま出し、HTML にしない', async () => {
    const w = world({overview: overviewReply({
      customers: {state: 'OK', current: true, epoch: EPOCH, seq: 5, writtenAt: STARTED,
        list: [rowOf({name: EVIL + '架空', plan: planOf({reasonCode: 'not_in_freee'})})]}
    })});
    await tick();
    for (const property of ['innerHTML', 'outerHTML', 'innerText']) {
      Object.defineProperty(w.Node.prototype, property, {
        set() { assert.fail('文字の代入は textContent を使う'); }
      });
    }
    w.ui.renderFreeePanel();
    assert.ok(w.ids['freee-rows'].textContent.indexOf(EVIL) >= 0);
    w.ui.openFreeeDialog('run', 'XX9001');
    w.ui.renderFreeeDialog();
    assert.ok(w.ids['freee-confirm-lines'].textContent.indexOf(EVIL) >= 0);
    w.ui.closeFreeeDialog();
    w.endDirect({phase: 'FAILED', kind: 'run', code: EVIL,
      result: resultOf({open: [{date: null, amount: null, account: EVIL}]})});
    w.ui.renderFreeeBanner();
    assert.ok(w.ids['freee-banner'].textContent.indexOf(EVIL) >= 0);
    assert.equal(tagsIn(w, w.root).length, 0);
  });

  // fbui 18
  asyncTest('fbui 18: 安全な乱数が無ければ窓を開かない', async () => {
    for (const cryptoValue of [null, {}]) {
      const w = world({browser: {crypto: cryptoValue}});
      await tick();
      w.ui.openFreeeDialog('run', 'XX9001');
      assert.equal(w.ui.state.freee.dialog, null);
      assert.equal(w.notice(), 'このブラウザでは使えません（安全な乱数を作れません）');
      assert.equal(w.startCalls().length, 0);
    }

    const getRandomOnly = world({browser: {crypto: {getRandomValues(array) {
      for (let index = 0; index < array.length; index += 1) array[index] = index;
      return array;
    }}}});
    await tick();
    getRandomOnly.ui.openFreeeDialog('run', 'XX9001');
    const token = getRandomOnly.ui.state.freee.dialog.token;
    assert.match(token, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(token.charAt(14), '4');
  });

  // fbui 19
  asyncTest('fbui 19: 状態の短い返事・壊れた返事・呼び出しの失敗', async () => {
    const none = world({status: {phase: 'NONE'}});
    await tick();
    none.ui.openFreeeDialog('run', 'XX9001');
    await none.submitDialog();
    none.advance(15000);
    await tick();
    assert.equal(none.bannerText(),
      '口座明細: この依頼は閉じられました');
    assert.equal(none.ui.state.freee.active, null);

    const unknown = world({status: {phase: 'UNKNOWN', code: 'FREEE_BANK_NOT_READY'}});
    await tick();
    unknown.ui.openFreeeDialog('run', 'XX9001');
    await unknown.submitDialog();
    unknown.advance(15000);
    await tick();
    assert.equal(unknown.ids['freee-banner'].children[0].textContent,
      '口座明細: 状態を確かめています…');
    assert.equal(unknown.ui.state.freee.active.code, 'FREEE_BANK_NOT_READY');
    unknown.advance(15000);
    await tick();
    assert.equal(unknown.statusCalls().length, 2);

    let brokenCount = 0;
    const broken = world({status: () => {
      brokenCount += 1;
      return brokenCount === 1 ? null : 'x';
    }});
    await tick();
    broken.ui.openFreeeDialog('run', 'XX9001');
    await broken.submitDialog();
    broken.advance(15000);
    await tick();
    let text = broken.ids['freee-banner'].children[0].textContent;
    assert.ok(text.indexOf('状態を確かめられませんでした。続けて確かめます') >= 0, text);
    broken.advance(15000);
    await tick();
    text = broken.ids['freee-banner'].children[0].textContent;
    assert.ok(text.indexOf('状態を確かめられませんでした。続けて確かめます') >= 0, text);
    assert.equal(broken.statusCalls().length, 2);

    const failing = world({status: () => { throw new Error('落ちました'); }});
    await tick();
    failing.ui.openFreeeDialog('run', 'XX9001');
    await failing.submitDialog();
    failing.advance(15000);
    await tick();
    assert.ok(failing.ids['freee-banner'].children[0].textContent.indexOf(
      '状態を確かめられませんでした。続けて確かめます') >= 0);
    failing.advance(15000);
    await tick();
    assert.equal(failing.statusCalls().length, 2);
  });

  // fbui 20
  asyncTest('fbui 20: REQUEST_ACTIVE は窓を閉じ、一覧を読み直して帯を出す', async () => {
    let overviewCount = 0;
    const w = world({
      start: {ok: false, code: 'REQUEST_ACTIVE'},
      overview: () => {
        overviewCount += 1;
        if (overviewCount === 1) return plain(overviewReply());
        return plain(overviewReply({active: statusReply({phase: 'RUNNING', progress: null})}));
      }
    });
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    const before = w.overviewCalls().length;
    await w.submitDialog();
    assert.equal(w.ui.state.freee.dialog, null);
    assert.equal(w.notice(), 'ほかの依頼が動いています。終わるまで待ってください');
    assert.equal(w.overviewCalls().length, before + 1);
    assert.equal(w.ids['freee-banner'].hidden, false);
    assert.ok(w.ids['freee-banner'].textContent.indexOf('架空 一郎を登録しています') >= 0);
  });

  // fbui 21
  asyncTest('fbui 21: 失敗の後の［やめる］だけ一覧を読み直す', async () => {
    const beforeSend = world();
    await tick();
    beforeSend.ui.openFreeeDialog('run', 'XX9001');
    const quiet = beforeSend.overviewCalls().length;
    beforeSend.ids['freee-confirm-cancel'].fire('click');
    await tick();
    assert.equal(beforeSend.ui.state.freee.dialog, null);
    assert.equal(beforeSend.overviewCalls().length, quiet);

    const afterFailure = world({start: () => { throw new Error('落ちました'); }});
    await tick();
    afterFailure.ui.openFreeeDialog('run', 'XX9001');
    const before = afterFailure.overviewCalls().length;
    await afterFailure.submitDialog();
    assert.notEqual(afterFailure.ui.state.freee.dialog, null);
    afterFailure.ids['freee-confirm-cancel'].fire('click');
    await tick();
    await tick();
    assert.equal(afterFailure.ui.state.freee.dialog, null);
    assert.equal(afterFailure.overviewCalls().length, before + 1);
  });

  // fbui 22
  asyncTest('fbui 22: ナビは登録中に止まり、取込中は開かない', async () => {
    const locked = world();
    await tick();
    locked.ui.state.registrationRegistering = true;
    locked.ui.renderRegistration();
    assert.equal(locked.ids['nav-freee'].disabled, true);

    const busy = world();
    await tick();
    busy.ui.state.importBusy = true;
    busy.ids['nav-freee'].fire('click');
    await tick();
    assert.equal(busy.ui.state.freeeOpen, false);
    assert.equal(busy.ids['freee-panel'].hidden, true);
  });

  // fbui 23
  asyncTest('fbui 23: freee を開いていないときの見せ方は今までと同じ式', async () => {
    for (const settingsOpen of [false, true]) {
      for (const cash of [false, true]) {
        const w = world();
        await tick();
        w.ui.state.settingsOpen = settingsOpen;
        w.ui.state.selectedCustomerId = cash ? 'XX9001' : null;
        w.ui.state.cashMode = cash ? 'cash' : 'card';
        w.ui.applyViewMode();
        assert.equal(w.stepsNode.hidden, settingsOpen || cash,
          'steps ' + settingsOpen + '/' + cash);
        assert.equal(w.workspaceNode.hidden, settingsOpen,
          'workspace ' + settingsOpen + '/' + cash);
        assert.equal(w.ids['final-wrap'].hidden, cash,
          'final-wrap ' + settingsOpen + '/' + cash);
        assert.equal(w.ids['cash-panel'].hidden, !cash,
          'cash-panel ' + settingsOpen + '/' + cash);
        assert.equal(w.ids['mode-switch'].hidden, settingsOpen || !cash,
          'mode-switch ' + settingsOpen + '/' + cash);
      }
    }
  });

  // fbui 24
  asyncTest('fbui 24: 終わりの返事の kind・all・managementId は見張っている依頼の値を使う', async () => {
    let runCount = 0;
    const runWorld = world({status: () => {
      runCount += 1;
      return plain(statusReply({
        requestId: REQUEST_ID, kind: null, all: null, managementId: null,
        phase: runCount <= 1 ? 'RUNNING' : 'STOPPED', code: null, result: resultOf()
      }));
    }});
    await tick();
    runWorld.ui.openFreeeDialog('run', 'XX9001');
    await runWorld.submitDialog();
    runWorld.advance(15000);
    await tick();
    runWorld.advance(15000);
    await tick();
    assert.equal(runWorld.bannerText(),
      '口座明細: 架空 一郎の登録を止めました（登録 3 件）');
    assert.equal(runWorld.ids['freee-banner'].children[0].className, 'freee-banner-item failed');

    let planCount = 0;
    const planWorld = world({status: () => {
      planCount += 1;
      return plain(statusReply({
        requestId: REQUEST_ID, kind: null, all: null, managementId: null,
        phase: planCount <= 1 ? 'RECEIVED' : 'DONE', finishedAt: FINISHED, result: resultOf()
      }));
    }});
    await tick();
    planWorld.ui.openFreeeDialog('plan', 'XX9001');
    await planWorld.submitDialog();
    planWorld.advance(15000);
    await tick();
    planWorld.advance(15000);
    await tick();
    assert.equal(planWorld.bannerText(),
      '口座明細: 架空 一郎の下見が終わりました（2 社）');
  });

  // fbui 25
  asyncTest('fbui 25: ブラウザが窓を閉じたときの片付けと、送信中・確かめられないときの扱い', async () => {
    // 送る前: 状態を空にするだけ。一覧は読まない。
    const quiet = world();
    await tick();
    quiet.ui.openFreeeDialog('run', 'XX9001');
    const quietBefore = quiet.overviewCalls().length;
    quiet.ids['freee-confirm'].open = false;
    quiet.ids['freee-confirm'].listeners.close.forEach((listener) => listener({type: 'close'}));
    assert.equal(quiet.ui.state.freee.dialog, null);
    assert.equal(quiet.overviewCalls().length, quietBefore);

    // 送信中: 何もしない。返事が分からなくなったら窓を開き直し、同じ印で押し直させる。
    const sending = world({start: () => ({defer: true})});
    await tick();
    sending.ui.openFreeeDialog('run', 'XX9001');
    const token = sending.ui.state.freee.dialog.token;
    sending.ids['freee-confirm-submit'].fire('click');
    await tick();
    assert.equal(sending.ui.state.freee.dialog.sending, true);
    sending.ids['freee-confirm'].open = false;
    sending.ids['freee-confirm'].listeners.close.forEach((listener) => listener({type: 'close'}));
    assert.notEqual(sending.ui.state.freee.dialog, null);
    assert.equal(sending.ui.state.freee.dialog.sending, true);

    sending.pending[0].reject(new Error('落ちました'));
    await tick();
    const dialog = sending.ui.state.freee.dialog;
    assert.notEqual(dialog, null);
    assert.equal(dialog.sending, false);
    assert.ok(dialog.message.indexOf('送れたか分かりません') >= 0, dialog.message);
    assert.equal(sending.ids['freee-confirm'].open, true);
    await sending.submitDialog();
    const calls = sending.startCalls();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].args[0].token, token);
    assert.deepEqual(plain(calls[1].args[0]), plain(calls[0].args[0]));

    // 送ったが返事が分からないまま閉じた: 一覧を 1 回読む。
    const closed = world({start: () => { throw new Error('落ちました'); }});
    await tick();
    closed.ui.openFreeeDialog('run', 'XX9001');
    await closed.submitDialog();
    assert.ok(closed.ui.state.freee.dialog.message.indexOf('送れたか分かりません') >= 0);
    const closedBefore = closed.overviewCalls().length;
    closed.ids['freee-confirm'].open = false;
    closed.ids['freee-confirm'].listeners.close.forEach((listener) => listener({type: 'close'}));
    assert.equal(closed.ui.state.freee.dialog, null);
    await tick();
    await tick();
    assert.equal(closed.overviewCalls().length, closedBefore + 1);
  });

  // fbui 26
  asyncTest('fbui 26: 古い一覧の返事は新しい見張りを消さない', async () => {
    let overviewCount = 0;
    const w = world({overview: () => {
      overviewCount += 1;
      if (overviewCount === 2) return {defer: true};
      return plain(overviewReply());
    }});
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    w.ui.loadFreeeOverview();
    await tick();
    assert.equal(w.pending.length, 1);

    await w.submitDialog();
    const active = w.ui.state.freee.active;
    assert.equal(active.requestId, REQUEST_ID);
    assert.equal(w.ui.state.freee.trackSeq, 1);
    const since = active.since;
    const intervals = w.intervals.size;

    w.pending[0].reply(plain(overviewReply({
      active: {phase: 'RUNNING'},
      customers: {state: 'OK', current: true, epoch: EPOCH, seq: 9, writtenAt: STARTED,
        list: [rowOf({name: '架空 古い'})]}
    })));
    await tick();
    assert.equal(w.ui.state.freee.problem, '');
    assert.equal(w.ids['freee-problem'].hidden, true);
    assert.equal(w.ui.state.freee.active, active);
    assert.equal(active.requestId, REQUEST_ID);
    assert.equal(active.since, since);
    assert.equal(w.intervals.size, intervals);
    assert.equal(w.ui.state.freee.trackSeq, 1);
    assert.ok(w.ids['freee-rows'].textContent.indexOf('架空 古い') >= 0,
      w.ids['freee-rows'].textContent);
  });

  // fbui 27
  asyncTest('fbui 27: 同じ ID の一覧は見張りを増やさず、failed を消して知らない phase を UNKNOWN にする', async () => {
    const w = world();
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    await w.submitDialog();
    const active = w.ui.state.freee.active;
    active.failed = true;
    const since = active.since;
    assert.equal(w.intervals.size, 1);

    w.responses.webAppFreeeBankOverview = plain(overviewReply({
      active: statusReply({phase: 'WEIRD'})
    }));
    await w.ui.loadFreeeOverview();
    await tick();
    assert.equal(w.ui.state.freee.active, active);
    assert.equal(active.phase, 'UNKNOWN');
    assert.equal(active.failed, false);
    assert.equal(active.since, since);
    assert.equal(w.intervals.size, 1);
  });

  // fbui 28
  asyncTest('fbui 28: 残りは 0 以上の整数で、合計が 1 以上のときだけ登録できる', async () => {
    const cases = [
      {name: 'fraction', remaining: {keep: 1.5, karibarai: 1}, ok: false},
      {name: 'string', remaining: {keep: '1', karibarai: 1}, ok: false},
      {name: 'negative', remaining: {keep: -1, karibarai: 2}, ok: false},
      {name: 'zero', remaining: {keep: 0, karibarai: 0}, ok: false},
      {name: 'one', remaining: {keep: 0, karibarai: 1}, ok: true}
    ];
    for (const item of cases) {
      const w = world({overview: overviewReply({
        customers: {state: 'OK', current: true, epoch: EPOCH, seq: 5, writtenAt: STARTED,
          list: [rowOf({remaining: item.remaining})]}
      })});
      await tick();
      const button = w.rowButton('XX9001', '登録');
      assert.equal(button.disabled, !item.ok, item.name);
      if (!item.ok) assert.equal(button.title, '登録する行が残っていません', item.name);
      w.ui.openFreeeDialog('run', 'XX9001');
      assert.equal(w.ui.state.freee.dialog === null, !item.ok, item.name);
      if (item.ok) assert.equal(w.ui.state.freee.dialog.total, 1, item.name);
    }

    const w = world({overview: overviewReply({
      customers: {state: 'OK', current: true, epoch: EPOCH, seq: 5, writtenAt: STARTED,
        list: [rowOf({remaining: {keep: 3, karibarai: 4}})]}
    })});
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    assert.equal(w.ui.state.freee.dialog.total, 7);
    assert.equal(w.ids['freee-count'].value, '7');
  });

  // fbui 29
  asyncTest('fbui 29: 設定が無くなったら窓・欄・見張り・自動の読み直しを片付ける', async () => {
    let bootCount = 0;
    const withoutFreee = () => {
      const reply = bootstrapReply();
      delete reply.freeeBank;
      return plain(reply);
    };
    const w = world({
      bootstrap: () => {
        bootCount += 1;
        return bootCount === 2 ? withoutFreee() : plain(bootstrapReply());
      },
      overview: overviewReply({
        customers: {state: 'OK', current: false, epoch: EPOCH, seq: 5, writtenAt: STARTED,
          list: [rowOf()]}
      })
    });
    await tick();
    await w.open();
    assert.notEqual(w.ui.state.freee.refreshTimer, null);
    w.ui.openFreeeDialog('plan', null);
    assert.notEqual(w.ui.state.freee.dialog, null);
    w.ui.freeeTrack({requestId: REQUEST_ID, kind: 'run', all: false, managementId: 'XX9001',
      phase: 'WAITING'});
    assert.notEqual(w.ui.state.freee.pollTimer, null);

    await w.ui.bootstrap();
    await tick();
    assert.equal(w.ui.state.freee.dialog, null);
    assert.equal(w.ids['freee-confirm'].open, false);
    assert.equal(w.ui.state.freeeOpen, false);
    assert.equal(w.ids['freee-panel'].hidden, true);
    assert.equal(w.ids['nav-freee'].hidden, true);
    assert.equal(w.ui.state.freee.pollTimer, null);
    assert.equal(w.ui.state.freee.refreshTimer, null);
    assert.equal(w.ui.state.freee.bootLoaded, false);
    assert.equal(w.ids['freee-banner'].hidden, true);

    const before = w.overviewCalls().length;
    await w.ui.bootstrap();
    await tick();
    assert.equal(w.overviewCalls().length, before + 1);
    assert.equal(w.ui.state.freee.bootLoaded, true);
  });

  // fbui 30
  asyncTest('fbui 30: 止まった帯の［読み直す］は見張りを始め直してから一覧を読む', async () => {
    const w = world();
    await tick();
    w.ui.openFreeeDialog('run', 'XX9001');
    await w.submitDialog();
    w.advance(6 * 3600 * 1000 + 1);
    await tick();
    const active = w.ui.state.freee.active;
    assert.equal(active.stalled, true);
    const before = w.overviewCalls().length;
    w.bannerButton('読み直す').fire('click');
    await tick();
    assert.equal(active.stalled, false);
    assert.equal(active.since, NOW + 6 * 3600 * 1000 + 1);
    assert.equal(active.failed, false);
    assert.equal(active.inFlight, false);
    assert.notEqual(w.ui.state.freee.pollTimer, null);
    assert.equal(w.overviewCalls().length, before + 1);
    w.advance(15000);
    await tick();
    assert.equal(w.statusCalls().length, 1);
  });

  // fbui 31
  asyncTest('fbui 31: 下見を止めたときは登録の件数を出さない', async () => {
    const w = world();
    await tick();
    w.ui.freeeFinish({requestId: REQUEST_ID, kind: 'plan', all: true, managementId: null,
      phase: 'STOPPED', code: 'STOP_FILE', result: resultOf()}, true);
    assert.equal(w.bannerText(), '口座明細: 全顧客の下見を止めました（止める合図で止めました）');
    assert.equal(w.ids['freee-banner'].children[0].className, 'freee-banner-item failed');

    w.ui.freeeFinish({requestId: REQUEST_ID, kind: 'plan', all: false, managementId: 'XX9001',
      phase: 'STOPPED', code: null, result: resultOf()}, true);
    assert.equal(w.bannerText(), '口座明細: 架空 一郎の下見を止めました');
  });

  // fbui 32
  asyncTest('fbui 32: 依頼 ID の無い active は読めないと出し、操作のボタンを止める', async () => {
    const w = world({overview: overviewReply({active: {phase: 'RUNNING'}})});
    await tick();
    await w.open();
    const text = '動いている依頼の状態を読めませんでした。［読み直す］を押してください';
    assert.equal(w.ui.state.freee.problem, text);
    assert.equal(w.ids['freee-problem'].textContent, text);
    assert.equal(w.ids['freee-problem'].hidden, false);
    assert.equal(w.ids['freee-plan-all'].disabled, true);
    assert.equal(w.rowButton('XX9001', '下見').disabled, true);
    assert.equal(w.rowButton('XX9001', '登録').disabled, true);
  });

  // fbui 33
  asyncTest('fbui 33: 始める返事の形が悪ければ窓を開いたまま同じ印で押し直させる', async () => {
    const badReplies = [
      null,
      {ok: true},
      {ok: false},
      {ok: false, code: 'FREEE_BANK_START_UNCONFIRMED'}
    ];
    for (const reply of badReplies) {
      const label = String(reply && reply.code) + '/' + String(reply && reply.ok);
      const w = world({start: reply});
      await tick();
      w.ui.openFreeeDialog('run', 'XX9001');
      const token = w.ui.state.freee.dialog.token;
      await w.submitDialog();
      const dialog = w.ui.state.freee.dialog;
      assert.ok(dialog, label);
      assert.equal(dialog.sending, false, label);
      assert.ok(dialog.message.indexOf('送れたか分かりません') >= 0, label + ': ' + dialog.message);
      assert.equal(w.ids['freee-confirm'].open, true, label);
      assert.equal(w.ui.state.freee.active, null, label);
      await w.submitDialog();
      const calls = w.startCalls();
      assert.equal(calls.length, 2, label);
      assert.equal(calls[1].args[0].token, token, label);
      assert.deepEqual(plain(calls[1].args[0]), plain(calls[0].args[0]), label);
    }
  });

  // fbui 34
  asyncTest('fbui 34: 終わりの後の一覧が current でなければ、欄を開いている間 15 秒ごとに読む', async () => {
    let overviewCount = 0;
    const w = world({
      status: statusReply({kind: 'plan', all: false, managementId: 'XX9001', phase: 'DONE',
        finishedAt: FINISHED, result: resultOf()}),
      overview: () => {
        overviewCount += 1;
        return plain(overviewReply({
          customers: {state: 'OK', current: overviewCount <= 2, epoch: EPOCH, seq: 5,
            writtenAt: STARTED, list: [rowOf()]}
        }));
      }
    });
    await tick();
    await w.open();
    assert.equal(w.ui.state.freee.refreshTimer, null);
    w.ui.openFreeeDialog('plan', 'XX9001');
    await w.submitDialog();
    w.advance(15000);
    await tick();
    assert.equal(w.ui.state.freee.active, null);
    assert.notEqual(w.ui.state.freee.refreshTimer, null);

    const before = w.overviewCalls().length;
    w.advance(15000);
    await tick();
    assert.equal(w.overviewCalls().length, before + 1);
  });

};

if (require.main === module) {
  const tests = [];
  module.exports({assert: require('node:assert/strict'), test: (name, fn) => tests.push(fn)});
  Promise.resolve().then(() => tests[0]()).then(() => console.log('CASE_DONE'))
    .catch((error) => { console.error(error.stack); process.exitCode = 1; });
}
