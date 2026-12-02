'use strict';

/**
 * 現金レシートの画面（仕様 `spec_cash_integration.md` §7・§7.1 の cashui 1〜25）。
 * 値はすべて架空。本番の ID・名前・メールアドレスは書かない。
 */
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {browserWorld} = require('./kw26-ui-helpers');
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = async () => { for (let i = 0; i < 24; i += 1) await Promise.resolve(); };

module.exports = ({test, assert}) => {
  function asyncTest(name, fn) {
    if (process.argv[2] === '--case') { if (process.argv[3] === name) test(name, fn); }
    else test(name, () => assert.match(execFileSync(process.execPath, [__filename, '--case', name],
      {encoding: 'utf8', timeout: 30000}), /^CASE_DONE$/m));
  }

  const STARTED = '2026-12-02T09:05:00+09:00';
  const FINISHED = '2026-12-02T09:20:00+09:00';
  const BOOK_URL = 'https://docs.google.com/spreadsheets/d/BOOKFAKE0001/edit';
  const EVIL = '<img src=x onerror=alert(1)>';

  const BOOTSTRAP = {
    actor: 'owner@example.invalid',
    isOwner: true,
    version: 'v-fake',
    importLanes: 1,
    maxFilesPerImport: 6,
    customers: [
      {customerId: 'K9001', customerName: '架空 太郎', customerCategory: 'INDIVIDUAL',
        canImport: true, cash: {registered: true, state: ''}},
      {customerId: 'K9002', customerName: '架空 花子', customerCategory: 'INDIVIDUAL',
        canImport: true, cash: {registered: false, state: ''}},
      {customerId: 'K9003', customerName: '架空 法人', customerCategory: 'CORPORATE',
        canImport: true, cash: {registered: false, state: ''}}
    ]
  };

  const REG_START = {
    ready: true,
    missing: [],
    categories: [{key: 'INDIVIDUAL', label: '個人', enabled: true},
      {key: 'CORPORATE', label: '法人', enabled: false}],
    customerFolders: [
      {folderId: 'reg-folder-1', folderName: '【代※現金シート】架空 太郎',
        displayName: '架空 太郎', registered: false}
    ]
  };

  const REG_READY = {
    status: 'READY',
    path: ['☆資料共有フォルダ', '令和8年分', '経費', 'クレジットカード支払い分'],
    statementFolderId: 'stmt-1',
    yearFolderId: 'year-1',
    reiwaYear: 8,
    fiscalYear: 2026,
    cardFolders: ['テストカード'],
    proposedName: '架空 太郎',
    nameProblem: null,
    folderProblem: null,
    contract: {
      status: 'MATCHED',
      tabName: 'R8.契約内容',
      matchedCustomerId: 'K9001',
      entries: [{customerId: 'K9001', name: '架空 太郎', usable: true, problem: null}]
    }
  };

  function overviewReply(overrides) {
    return Object.assign({
      ok: true,
      folderName: '現金使用分レシート',
      pending: 3,
      excluded: 1,
      tooMany: false,
      months: [
        {name: '1月', pending: 2, excluded: 0},
        {name: '', pending: 1, excluded: 1}
      ],
      review: {
        available: true,
        untouched: 2,
        remaining: 1,
        months: [
          {name: '1月', untouched: 1, remaining: 1},
          {name: '', untouched: 1, remaining: 0}
        ]
      },
      cashbookUrl: BOOK_URL,
      last: {state: 'NONE', summary: '', startedAt: '', finishedAt: ''}
    }, overrides || {});
  }

  function inspectReply(overrides) {
    return Object.assign({
      status: 'READY',
      cashFolderId: 'cash-folder-fake-1',
      name: '現金使用分レシート',
      monthFolders: ['1月', '2月'],
      cashbookName: '架空 太郎_現金出納帳_2026',
      alreadyRegistered: false
    }, overrides || {});
  }

  function baseResponses(bootstrap, extra) {
    return Object.assign({
      webAppBootstrap: plain(bootstrap),
      webAppListFolder: {kind: 'FOLDERS', folders: []},
      webAppListDestinations: {destinations: []},
      webAppListReviews: {reviews: [], partnerTotal: 0, otherReviews: [], otherTotal: 0},
      webAppPartnerNames: {active: [], retired: []},
      webAppRegistrationStart: plain(REG_START),
      webAppRegistrationInspect: plain(REG_READY),
      webAppRegisterCustomer: {ok: true, customerId: 'K9001', customerName: '架空 太郎',
        rowNumber: 3, alreadyRegistered: false},
      webAppCashOverview: plain(overviewReply()),
      webAppCashStatus: plain({state: 'RUNNING', startedAt: STARTED}),
      webAppStartCashRun: plain({ok: true, state: 'RUNNING', startedAt: STARTED}),
      webAppCashRegistrationInspect: plain(inspectReply()),
      webAppRegisterCashReceipts: {ok: true, alreadyRegistered: false}
    }, extra || {});
  }

  function world(extra, options) {
    const opts = options || {};
    const bootstrap = opts.bootstrap || BOOTSTRAP;
    const responses = baseResponses(bootstrap, extra);
    const w = browserWorld(responses, opts.browser || {});
    const steps = new w.Node('div');
    steps.className = 'steps';
    w.root.appendChild(steps);
    const workspace = new w.Node('main');
    workspace.className = 'workspace';
    w.root.appendChild(workspace);
    w.ui.el['settings-panel'].hidden = true;
    w.ui.state.isOwner = bootstrap.isOwner === true;
    w.ui.state.actor = bootstrap.actor;
    w.ui.state.version = bootstrap.version;
    w.ui.state.importLanes = bootstrap.importLanes;
    w.ui.state.maxFilesPerImport = bootstrap.maxFilesPerImport;
    w.ui.state.customers = plain(bootstrap.customers || []);
    w.stepsNode = steps;
    w.workspaceNode = workspace;
    w.responses = responses;
    w.namedCalls = (name) => w.calls.filter((call) => call.name === name);
    w.overviewCalls = () => w.namedCalls('webAppCashOverview');
    w.statusCalls = () => w.namedCalls('webAppCashStatus');
    w.startCalls = () => w.namedCalls('webAppStartCashRun');
    w.inspectCalls = () => w.namedCalls('webAppCashRegistrationInspect');
    w.registerCalls = () => w.namedCalls('webAppRegisterCashReceipts');
    w.select = async (customerId) => {
      await w.ui.chooseCustomer(customerId);
      await tick();
    };
    w.enterCash = async () => {
      w.ids['mode-cash'].fire('click');
      await tick();
      await tick();
    };
    w.enterCard = async () => {
      w.ids['mode-card'].fire('click');
      await tick();
    };
    w.start = async (confirm) => {
      w.ids['cash-start'].fire('click');
      await tick();
      if (confirm !== false) {
        w.ids['confirm-submit'].fire('click');
        await tick();
        await tick();
      }
    };
    w.tickAdvance = async (ms) => {
      w.advance(ms);
      await tick();
      await tick();
    };
    w.open = async () => { w.ids['nav-settings'].fire('click'); await tick(); };
    w.bannerText = () => w.ui.el['cash-banner'].textContent;
    w.customerButton = (name) => w.ui.el['customer-list'].children.find((button) =>
      button.children[0] && button.children[0].textContent === name) || null;
    w.cashTag = (name) => {
      const button = w.customerButton(name);
      if (!button) return null;
      const tag = button.children[1].children.find((child) => child.className === 'tag cash');
      return tag ? tag.textContent : null;
    };
    w.chooseCustomerSelect = (customerId) => {
      w.ids['cash-reg-customer'].value = customerId;
      w.ids['cash-reg-customer'].fire('change');
    };
    return w;
  }

  function clockText(value) {
    return new Intl.DateTimeFormat('ja-JP',
      {hour: '2-digit', minute: '2-digit', hour12: false}).format(new Date(value));
  }

  function allTags(node, out) {
    node.children.forEach((child) => { out.push(child.tagName); allTags(child, out); });
    return out;
  }

  // cashui 1
  asyncTest('cashui 1: the menu says 取込・記帳 and settings returns to it', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    assert.ok(source.indexOf('<button type="button" id="nav-import" class="active">取込・記帳</button>') >= 0);
    assert.ok(source.indexOf('<button id="settings-back" type="button" class="button">取込・記帳へ戻る</button>') >= 0);
    assert.ok(source.indexOf('id="cash-banner"') >= 0);
  });

  // cashui 2
  asyncTest('cashui 2: the switch appears with a customer, starts on card, and hides in settings', async () => {
    const w = world();
    assert.equal(w.ids['mode-switch'].hidden, true);
    await w.select('K9001');
    assert.equal(w.ids['mode-switch'].hidden, false);
    assert.equal(w.ids['mode-customer-name'].textContent, '架空 太郎');
    assert.equal(w.ids['mode-card'].getAttribute('aria-pressed'), 'true');
    assert.equal(w.ids['mode-cash'].getAttribute('aria-pressed'), 'false');
    assert.equal(w.workspaceNode.className, 'workspace');
    assert.equal(w.ui.el['cash-panel'].hidden, true);
    await w.open();
    assert.equal(w.ids['mode-switch'].hidden, true);

    const empty = world();
    empty.ui.renderSelection();
    assert.equal(empty.ids['mode-switch'].hidden, true);
  });

  // cashui 3
  asyncTest('cashui 3: unregistered and non-owner customers cannot switch to cash', async () => {
    const w = world();
    await w.select('K9002');
    assert.equal(w.ids['mode-cash'].disabled, true);
    assert.equal(w.ids['mode-cash-note'].textContent, '設定で登録できます');
    w.ui.chooseCashMode('cash');
    assert.equal(w.ui.state.cashMode, 'card');

    const nonOwner = world(null, {bootstrap: Object.assign({}, BOOTSTRAP, {isOwner: false})});
    await nonOwner.select('K9001');
    assert.equal(nonOwner.ids['mode-cash'].disabled, true);
    assert.equal(nonOwner.ids['mode-cash-note'].textContent, '現金レシートはオーナーだけが使えます');
    nonOwner.ui.chooseCashMode('cash');
    assert.equal(nonOwner.ui.state.cashMode, 'card');
  });

  // cashui 4
  asyncTest('cashui 4: cash mode hides the steps and card panels and returning restores them', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    [
      '.workspace.cash-mode > .panel:not(.customers):not(.cash) { display: none; }',
      '.panel.cash { grid-column: 2 / -1; grid-row: 1 / span 2; }',
      '.panel.cash[hidden] { display: none; }',
      '.mode-switch[hidden] { display: none; }',
      '.cash-banner[hidden] { display: none; }',
      '.panel.cash { grid-column: 2; grid-row: 1 / span 3; }'
    ].forEach((rule) => assert.ok(source.indexOf(rule) >= 0, rule));

    const w = world();
    await w.select('K9001');
    w.ui.state.selectedFolderId = 'folder-fake-1';
    w.ui.state.partnerInputs.set('review-1', {partner: '架空商店'});
    w.ui.renderSelection();
    const before = {
      folder: w.ui.state.selectedFolderId,
      filesHidden: w.ui.el['files-content'].hidden,
      reviewHidden: w.ui.el['review-content'].hidden,
      importDisabled: w.ids['import-button'].disabled
    };
    await w.enterCash();
    assert.equal(w.workspaceNode.className, 'workspace cash-mode');
    assert.equal(w.stepsNode.hidden, true);
    assert.equal(w.ui.el['final-wrap'].hidden, true);
    assert.equal(w.ui.el['cash-panel'].hidden, false);

    await w.enterCard();
    assert.equal(w.workspaceNode.className, 'workspace');
    assert.equal(w.stepsNode.hidden, false);
    assert.equal(w.ui.el['final-wrap'].hidden, false);
    assert.equal(w.ui.el['cash-panel'].hidden, true);
    assert.equal(w.ui.state.selectedFolderId, before.folder);
    assert.equal(w.ui.el['files-content'].hidden, before.filesHidden);
    assert.equal(w.ui.el['review-content'].hidden, before.reviewHidden);
    assert.equal(w.ids['import-button'].disabled, before.importDisabled);
  });

  // cashui 5
  asyncTest('cashui 5: entering cash calls the overview once and draws counts, months and the link', async () => {
    const w = world();
    await w.select('K9001');
    await w.enterCash();
    const calls = w.overviewCalls();
    assert.equal(calls.length, 1);
    assert.deepEqual(plain(calls[0].args), ['K9001']);
    const text = w.ids['cash-overview'].textContent;
    assert.ok(text.indexOf('フォルダ：現金使用分レシート') >= 0, text);
    assert.ok(text.indexOf('まだ読んでいないレシート：2 本') >= 0, text);
    assert.ok(text.indexOf('要確認が残るレシート：1 本') >= 0, text);
    assert.ok(text.indexOf('対象外：1 本') >= 0, text);
    assert.ok(text.indexOf('（直下）') >= 0, text);
    const anchors = w.ui.el['cash-overview'].querySelectorAll('a');
    assert.equal(anchors.length, 1);
    assert.equal(anchors[0].getAttribute('href'), BOOK_URL);
    assert.equal(anchors[0].getAttribute('target'), '_blank');
    assert.equal(w.ui.el['cash-overview'].querySelectorAll('tr').length, 3);

    const tooMany = world({webAppCashOverview: plain(overviewReply({
      pending: null, excluded: null, months: [], tooMany: true,
      review: {available: false, untouched: null, remaining: null, months: []}
    }))});
    await tooMany.select('K9001');
    await tooMany.enterCash();
    assert.ok(tooMany.ids['cash-overview'].textContent
      .indexOf('レシートが多すぎて数えられません') >= 0);

    const noSplit = world({webAppCashOverview: plain(overviewReply({
      pending: 5, review: {available: false, untouched: null, remaining: null, months: []}
    }))});
    await noSplit.select('K9001');
    await noSplit.enterCash();
    assert.ok(noSplit.ids['cash-overview'].textContent
      .indexOf('未記帳：5 本（内訳は出せませんでした）') >= 0);

    const failed = world({webAppCashOverview: {ok: false, code: 'CASH_NOT_REGISTERED'}});
    await failed.select('K9001');
    await failed.enterCash();
    assert.equal(failed.ids['cash-overview'].textContent,
      'この顧客には現金レシートが登録されていません（「設定」で登録できます）。');
  });

  // cashui 6
  asyncTest('cashui 6: an old overview reply is discarded after a customer change or card mode', async () => {
    const changed = world({webAppCashOverview: (customerId) => customerId === 'K9001' ?
      {defer: true} : plain(overviewReply({folderName: '新しい数え'}))});
    await changed.select('K9001');
    changed.ids['mode-cash'].fire('click');
    await tick();
    assert.equal(changed.pending.length, 1);
    await changed.select('K9002');
    changed.pending[0].reply(plain(overviewReply({folderName: '古い数え'})));
    await tick();
    assert.equal(changed.ui.state.cashOverview, null);
    assert.equal(changed.ids['cash-overview'].textContent.indexOf('古い数え'), -1);

    const card = world({webAppCashOverview: {defer: true}});
    await card.select('K9001');
    card.ids['mode-cash'].fire('click');
    await tick();
    card.ids['mode-card'].fire('click');
    await tick();
    card.pending[0].reply(plain(overviewReply({folderName: '古い数え'})));
    await tick();
    assert.equal(card.ui.state.cashOverview, null);
    assert.equal(card.ids['cash-overview'].textContent.indexOf('古い数え'), -1);

    // 同じ顧客・同じ表示でも、数え直した前の返事は世代で捨てる。
    const same = world({webAppCashOverview: () => ({defer: true})});
    await same.select('K9001');
    same.ids['mode-cash'].fire('click');
    await tick();
    same.ui.loadCashOverview('K9001');
    await tick();
    assert.equal(same.pending.length, 2);
    same.pending[0].reply(plain(overviewReply({folderName: '古い数え'})));
    await tick();
    assert.equal(same.ui.state.cashOverview, null, '古い世代の数えを残している');
    assert.equal(same.ids['cash-overview'].textContent.indexOf('古い数え'), -1);
    same.pending[1].reply(plain(overviewReply({folderName: '新しい数え'})));
    await tick();
    assert.ok(same.ids['cash-overview'].textContent.indexOf('新しい数え') >= 0);
  });

  // cashui 7
  asyncTest('cashui 7: the start confirmation names the counts and sends only the customer id', async () => {
    const w = world();
    await w.select('K9001');
    await w.enterCash();
    w.ids['cash-start'].fire('click');
    await tick();
    assert.equal(w.ids['confirm-dialog'].open, true);
    assert.ok(w.ids['confirm-intro'].textContent.indexOf('架空 太郎') >= 0);
    assert.ok(w.ids['confirm-intro'].textContent.indexOf('まだ読んでいない 2 本・要確認が残る 1 本') >= 0);
    assert.ok(w.ids['confirm-intro'].textContent.indexOf('途中で止められません') >= 0);
    w.ids['confirm-cancel'].fire('click');
    await tick();
    assert.equal(w.startCalls().length, 0);

    await w.start();
    const calls = w.startCalls();
    assert.equal(calls.length, 1);
    assert.deepEqual(plain(calls[0].args), ['K9001']);
    assert.equal(w.ui.isMutationBusy(), false);
    const buttons = w.ui.el['customer-list'].children;
    assert.ok(buttons.every((button) => button.disabled === false));
    await w.select('K9002');
    assert.equal(w.ui.state.selectedCustomerId, 'K9002');
    assert.equal(w.ids['import-button'].disabled, true);
  });

  // cashui 8
  asyncTest('cashui 8: the banner shows the running text and one 15 second interval', async () => {
    const w = world();
    await w.select('K9001');
    await w.enterCash();
    await w.start();
    assert.equal(w.bannerText(),
      '現金レシート：架空 太郎 記帳中（開始 ' + clockText(STARTED) + '）');
    assert.equal(w.intervals.size, 1);
    const id = Array.from(w.intervals.keys())[0];
    assert.equal(w.intervalDelays.get(id), 15000);
  });

  // cashui 9
  asyncTest('cashui 9: polling calls only the status, and DONE shows the result and stops', async () => {
    const w = world();
    await w.select('K9001');
    await w.enterCash();
    await w.start();
    const before = w.calls.length;
    await w.tickAdvance(15000);
    const added = w.calls.slice(before);
    assert.equal(added.length, 1);
    assert.equal(added[0].name, 'webAppCashStatus');
    assert.deepEqual(plain(added[0].args), ['K9001']);

    w.responses.webAppCashStatus = plain({state: 'DONE', summary: '3 件', startedAt: STARTED,
      finishedAt: FINISHED});
    await w.tickAdvance(15000);
    assert.ok(w.bannerText().indexOf('完了：3 件') >= 0, w.bannerText());
    assert.equal(w.ui.el['cash-banner'].querySelectorAll('a').length, 1);
    assert.equal(w.ui.el['cash-banner'].querySelectorAll('button').length, 1);
    assert.equal(w.intervals.size, 0);

    w.ui.el['cash-banner'].querySelectorAll('button')[0].fire('click');
    await tick();
    assert.equal(w.ui.el['cash-banner'].hidden, true);
  });

  // cashui 10
  asyncTest('cashui 10: the banner survives a card mode switch, a customer change and settings', async () => {
    const w = world();
    await w.select('K9001');
    await w.enterCash();
    await w.start();
    const text = w.bannerText();
    assert.ok(text.indexOf('記帳中') >= 0);
    await w.enterCard();
    assert.equal(w.bannerText(), text);
    await w.select('K9002');
    assert.ok(w.ui.state.cashRuns['K9001'], '顧客を変えると見張りが消えている');
    w.ui.renderCashBanner();
    assert.equal(w.bannerText(), text);
    await w.open();
    assert.equal(w.bannerText(), text);
  });

  // cashui 11
  asyncTest('cashui 11: a stale status reply is dropped and no second poll is sent while in flight', async () => {
    const w = world();
    await w.select('K9001');
    await w.enterCash();
    await w.start();
    w.responses.webAppCashStatus = () => ({defer: true});
    await w.tickAdvance(15000);
    assert.equal(w.statusCalls().length, 1);
    assert.equal(w.pending.length, 1);
    await w.tickAdvance(15000);
    assert.equal(w.statusCalls().length, 1, '問い合わせ中に 2 本目を出している');

    w.ui.cashTrackRun('K9001', 'STARTING', '');
    w.pending[0].reply(plain({state: 'DONE', summary: '古い結果', startedAt: STARTED,
      finishedAt: FINISHED}));
    await tick();
    assert.ok(w.bannerText().indexOf('古い結果') < 0, w.bannerText());
    assert.ok(w.bannerText().indexOf('起動しています') >= 0, w.bannerText());
    assert.equal(w.ui.state.cashRuns['K9001'].state, 'STARTING');
  });

  // cashui 12
  asyncTest('cashui 12: bootstrap resumes RUNNING and STARTING customers immediately', async () => {
    const running = world({
      webAppBootstrap: plain(Object.assign({}, BOOTSTRAP, {
        customers: [Object.assign({}, BOOTSTRAP.customers[0],
          {cash: {registered: true, state: 'RUNNING'}})]
      }))
    }, {bootstrap: Object.assign({}, BOOTSTRAP, {
      customers: [Object.assign({}, BOOTSTRAP.customers[0],
        {cash: {registered: true, state: 'RUNNING'}})]
    })});
    await running.ui.bootstrap();
    await tick();
    assert.equal(running.statusCalls().length, 1);
    assert.deepEqual(plain(running.statusCalls()[0].args), ['K9001']);
    assert.equal(running.intervals.size, 1);

    const starting = world({
      webAppBootstrap: plain(Object.assign({}, BOOTSTRAP, {
        customers: [Object.assign({}, BOOTSTRAP.customers[0],
          {cash: {registered: true, state: 'STARTING'}})]
      }))
    });
    await starting.ui.bootstrap();
    await tick();
    assert.equal(starting.statusCalls().length, 1);
    assert.equal(starting.intervals.size, 1);

    const done = world({
      webAppBootstrap: plain(Object.assign({}, BOOTSTRAP, {
        customers: [Object.assign({}, BOOTSTRAP.customers[0],
          {cash: {registered: true, state: 'DONE'}})]
      }))
    });
    await done.ui.bootstrap();
    await tick();
    assert.equal(done.statusCalls().length, 0);
    assert.equal(done.intervals.size, 0);

    const empty = world({
      webAppBootstrap: plain(Object.assign({}, BOOTSTRAP, {
        customers: [Object.assign({}, BOOTSTRAP.customers[0],
          {cash: {registered: true, state: ''}})]
      }))
    });
    await empty.ui.bootstrap();
    await tick();
    assert.equal(empty.statusCalls().length, 0);

    const nonOwner = world({
      webAppBootstrap: plain(Object.assign({}, BOOTSTRAP, {
        isOwner: false,
        customers: [Object.assign({}, BOOTSTRAP.customers[0],
          {cash: {registered: true, state: 'RUNNING'}})]
      }))
    }, {bootstrap: Object.assign({}, BOOTSTRAP, {
      isOwner: false,
      customers: [Object.assign({}, BOOTSTRAP.customers[0],
        {cash: {registered: true, state: 'RUNNING'}})]
    })});
    await nonOwner.ui.bootstrap();
    await tick();
    assert.equal(nonOwner.statusCalls().length, 0);
  });

  // cashui 13
  asyncTest('cashui 13: start reply codes drive the watch, the notice and the overview reload', async () => {
    const already = world({webAppStartCashRun: {ok: false, code: 'CASH_ALREADY_RUNNING'}});
    await already.select('K9001');
    await already.enterCash();
    await already.start();
    assert.ok(already.ui.state.cashRuns['K9001']);
    assert.ok(already.ids.notice.className.indexOf('warning') >= 0);
    assert.ok(already.ids.notice.textContent.indexOf('起動中・記帳中') >= 0);
    assert.ok(already.bannerText().indexOf('状態を確かめています') >= 0);

    const unconfirmed = world({webAppStartCashRun: {ok: false, code: 'CASH_START_UNCONFIRMED'}});
    await unconfirmed.select('K9001');
    await unconfirmed.enterCash();
    await unconfirmed.start();
    assert.ok(unconfirmed.bannerText().indexOf('起動しています') >= 0);

    const failedStart = world({webAppStartCashRun: {ok: false, code: 'CASH_START_FAILED', status: 403}});
    await failedStart.select('K9001');
    await failedStart.enterCash();
    const before = failedStart.overviewCalls().length;
    await failedStart.start();
    assert.equal(failedStart.ui.state.cashRuns['K9001'], undefined);
    assert.ok(failedStart.ids.notice.textContent.indexOf('HTTP 403') >= 0);
    assert.equal(failedStart.overviewCalls().length, before + 1);

    const thrown = world({webAppStartCashRun: new Error('起動に失敗しました')});
    await thrown.select('K9001');
    await thrown.enterCash();
    const beforeThrown = thrown.overviewCalls().length;
    await thrown.start();
    assert.ok(thrown.ids.notice.textContent.indexOf('起動に失敗しました') >= 0);
    assert.equal(thrown.overviewCalls().length, beforeThrown + 1);
  });

  // cashui 14
  asyncTest('cashui 14: two clicks never open a second dialog or send a second start', async () => {
    const w = world({webAppStartCashRun: () => ({defer: true})});
    await w.select('K9001');
    await w.enterCash();
    w.ids['cash-start'].fire('click');
    await tick();
    const resolve = w.ui.state.formatConfirmResolve;
    assert.equal(typeof resolve, 'function');
    w.ids['cash-start'].fire('click');
    await tick();
    assert.equal(w.ui.state.formatConfirmResolve, resolve, '確かめの窓の約束が置き換わった');
    w.ids['confirm-submit'].fire('click');
    await tick();
    assert.equal(w.startCalls().length, 1);
    w.ids['cash-start'].fire('click');
    await tick();
    assert.equal(w.startCalls().length, 1);
    assert.equal(w.ui.state.formatConfirmResolve, null);
    assert.equal(w.ids['confirm-dialog'].open, false);
    w.pending[0].reply(plain({ok: true, state: 'RUNNING', startedAt: STARTED}));
    await tick();
    assert.equal(w.ui.state.cashStartBusy, false);

    // 起動中（cashStartBusy）は、直に呼んでも窓を開かず、呼ばない（§7.2 の 3）。
    const busy = world();
    await busy.select('K9001');
    await busy.enterCash();
    busy.ui.state.cashStartBusy = true;
    await busy.ui.startCashRunFromPanel();
    await tick();
    assert.equal(busy.ui.state.formatConfirmResolve, null);
    assert.notEqual(busy.ids['confirm-dialog'].open, true);
    assert.equal(busy.startCalls().length, 0);

    // 窓が開いている間に見張りが付いたら、［実行する］でも起動しない（§7.2 の 3）。
    const raced = world({webAppStartCashRun: () => ({defer: true})});
    await raced.select('K9001');
    await raced.enterCash();
    raced.ids['cash-start'].fire('click');
    await tick();
    assert.equal(typeof raced.ui.state.formatConfirmResolve, 'function');
    raced.ui.cashTrackRun('K9001', 'RUNNING', STARTED);
    await tick();
    raced.ids['confirm-submit'].fire('click');
    await tick();
    await tick();
    assert.equal(raced.startCalls().length, 0);
  });

  // cashui 15
  asyncTest('cashui 15: after two hours polling stops and the banner asks for a reload', async () => {
    const base = Date.parse('2026-12-02T09:00:00+09:00');
    const w = world({}, {browser: {clock: true, now: base}});
    await w.select('K9001');
    await w.enterCash();
    await w.start();
    w.setNow(base + 7200001);
    await w.tickAdvance(1);
    assert.ok(w.bannerText().indexOf('2 時間たっても終わりを確かめられません') >= 0, w.bannerText());
    assert.equal(w.ui.el['cash-banner'].querySelectorAll('button').length, 1);
    assert.equal(w.intervals.size, 0);
  });

  // cashui 16
  asyncTest('cashui 16: UNKNOWN and a failed poll keep the watch and show the banner', async () => {
    const w = world();
    await w.select('K9001');
    await w.enterCash();
    await w.start();
    w.responses.webAppCashStatus = plain({state: 'UNKNOWN', startedAt: STARTED});
    await w.tickAdvance(15000);
    assert.ok(w.bannerText().indexOf('状態を確かめています') >= 0);
    assert.equal(w.intervals.size, 1);

    w.responses.webAppCashStatus = new Error('状態を読めません');
    await w.tickAdvance(15000);
    assert.ok(w.bannerText().indexOf('状態を確かめています') >= 0);
    assert.ok(w.bannerText().indexOf('状態を聞けませんでした') >= 0);
    assert.equal(w.intervals.size, 1);

    w.responses.webAppCashStatus = plain({state: 'NONE'});
    await w.tickAdvance(15000);
    assert.equal(w.ui.state.cashRuns['K9001'], undefined);
    assert.equal(w.ui.el['cash-banner'].hidden, true);
    assert.equal(w.intervals.size, 0);
  });

  // cashui 17
  asyncTest('cashui 17: the customer tag shows 現金, then 記帳中, then 現金 after dismissal', async () => {
    const w = world();
    await w.select('K9001');
    assert.equal(w.cashTag('架空 太郎'), '現金');
    await w.enterCash();
    await w.start();
    assert.equal(w.cashTag('架空 太郎'), '現金 記帳中');
    w.responses.webAppCashStatus = plain({state: 'DONE', summary: '完了', startedAt: STARTED,
      finishedAt: FINISHED});
    await w.tickAdvance(15000);
    assert.equal(w.cashTag('架空 太郎'), '現金');
    w.ui.el['cash-banner'].querySelectorAll('button')[0].fire('click');
    await tick();
    assert.equal(w.cashTag('架空 太郎'), '現金');
  });

  // cashui 18
  asyncTest('cashui 18: a running card import still allows cash mode and starting cash', async () => {
    const w = world();
    await w.select('K9001');
    w.ui.state.importBusy = true;
    w.ui.renderSelection();
    assert.ok(w.ui.el['customer-list'].children.every((button) => button.disabled === true));
    w.ids['mode-cash'].fire('click');
    await tick();
    assert.equal(w.ui.state.cashMode, 'cash');
    assert.equal(w.ids['cash-start'].disabled, false);
  });

  // cashui 19
  asyncTest('cashui 19: an overview whose last run is RUNNING adds a watch', async () => {
    const w = world({webAppCashOverview: plain(overviewReply({
      last: {state: 'RUNNING', summary: '', startedAt: STARTED, finishedAt: ''}
    }))});
    await w.select('K9001');
    await w.enterCash();
    assert.ok(w.ui.state.cashRuns['K9001']);
    assert.equal(w.ui.el['cash-banner'].hidden, false);
    assert.ok(w.bannerText().indexOf('記帳中') >= 0);
    assert.equal(w.intervals.size, 1);
  });

  // cashui 20
  asyncTest('cashui 20: the registration view inspects, offers choices and drops stale replies', async () => {
    const w = world();
    await w.open();
    w.ids['settings-view-cash'].fire('click');
    await tick();
    assert.equal(w.ids['settings-heading'].textContent, '現金レシートの登録');
    assert.equal(w.ids['settings-view-registration'].getAttribute('aria-pressed'), 'false');
    assert.equal(w.ids['settings-view-freee-card'].getAttribute('aria-pressed'), 'false');
    assert.equal(w.ids['settings-view-cash'].getAttribute('aria-pressed'), 'true');
    assert.equal(w.ui.el['registration-view'].hidden, true);
    assert.equal(w.ui.el['freee-card-view'].hidden, true);
    assert.equal(w.ui.el['cash-registration-view'].hidden, false);
    assert.equal(w.ui.el['cash-reg-customer'].options.length, 4);
    assert.equal(w.ui.el['cash-reg-customer'].options[3].disabled, true);
    assert.ok(w.ui.el['cash-reg-customer'].options[3].textContent
      .indexOf('法人は登録できません') >= 0);

    const deferred = world({webAppCashRegistrationInspect: {defer: true}});
    await deferred.open();
    deferred.ids['settings-view-cash'].fire('click');
    await tick();
    deferred.chooseCustomerSelect('K9001');
    await tick();
    assert.deepEqual(plain(deferred.inspectCalls()[0].args), ['K9001', null]);
    assert.equal(deferred.ids['cash-reg-status'].textContent, '調べています…');
    deferred.pending[0].reply(plain(inspectReply()));
    await tick();
    const readyText = deferred.ids['cash-reg-status'].textContent;
    assert.ok(readyText.indexOf('フォルダ：現金使用分レシート') >= 0, readyText);
    assert.ok(readyText.indexOf('月のフォルダ：2 個（1月・2月）') >= 0, readyText);
    assert.ok(readyText.indexOf('作る出納帳：架空 太郎_現金出納帳_2026') >= 0, readyText);
    assert.equal(deferred.ids['cash-reg-submit'].disabled, false);

    const registered = world({webAppCashRegistrationInspect: plain(
      inspectReply({alreadyRegistered: true}))});
    await registered.open();
    registered.ids['settings-view-cash'].fire('click');
    await tick();
    registered.chooseCustomerSelect('K9001');
    await tick();
    assert.ok(registered.ids['cash-reg-status'].textContent.indexOf('この顧客は登録済みです。') >= 0);
    assert.equal(registered.ids['cash-reg-submit'].disabled, true);

    const choice = world({webAppCashRegistrationInspect: plain({
      status: 'NEED_CHOICE',
      choices: [{id: 'choice-1', name: '現金(ポイント等)支払分'},
        {id: 'choice-2', name: '現金使用分レシート'}]
    })});
    await choice.open();
    choice.ids['settings-view-cash'].fire('click');
    await tick();
    choice.chooseCustomerSelect('K9001');
    await tick();
    assert.ok(choice.ids['cash-reg-status'].textContent
      .indexOf('「現金」を含むフォルダが 2 個あります') >= 0);
    const choiceButtons = choice.ui.el['cash-reg-choices'].children;
    assert.equal(choiceButtons.length, 2);
    choiceButtons[0].fire('click');
    await tick();
    assert.deepEqual(plain(choice.inspectCalls().slice(-1)[0].args), ['K9001', 'choice-1']);

    const stopped = world({webAppCashRegistrationInspect: plain({
      status: 'STOPPED', code: 'CASH_FOLDER_NOT_FOUND',
      childNames: ['現金(ポイント等)支払分', '現金使用分レシート']
    })});
    await stopped.open();
    stopped.ids['settings-view-cash'].fire('click');
    await tick();
    stopped.chooseCustomerSelect('K9001');
    await tick();
    assert.ok(stopped.ids['cash-reg-status'].textContent
      .indexOf('経費のフォルダの中に「現金」を含むフォルダが見つかりません。') >= 0);
    assert.ok(stopped.ids['cash-reg-status'].textContent
      .indexOf('経費のフォルダの中：現金(ポイント等)支払分・現金使用分レシート') >= 0);
    assert.equal(stopped.ui.el['cash-reg-choices'].children.length, 0);

    const stale = world({webAppCashRegistrationInspect: (customerId) => customerId === 'K9001' ?
      {defer: true} : plain(inspectReply({name: '新しいフォルダ'}))});
    await stale.open();
    stale.ids['settings-view-cash'].fire('click');
    await tick();
    stale.chooseCustomerSelect('K9001');
    await tick();
    stale.chooseCustomerSelect('K9002');
    await tick();
    stale.pending[0].reply(plain(inspectReply({name: '古いフォルダ'})));
    await tick();
    assert.ok(stale.ids['cash-reg-status'].textContent.indexOf('新しいフォルダ') >= 0,
      stale.ids['cash-reg-status'].textContent);
    assert.equal(stale.ids['cash-reg-status'].textContent.indexOf('古いフォルダ'), -1);
    assert.equal(stale.ui.state.cashRegResult.name, '新しいフォルダ',
      '古い下調べの返事で結果が置き換わった');
  });

  // cashui 21
  asyncTest('cashui 21: registration sends exactly customerId and cashFolderId and reloads', async () => {
    let bootstrapCalls = 0;
    const w = world({
      webAppBootstrap: () => {
        bootstrapCalls += 1;
        const copy = plain(BOOTSTRAP);
        if (bootstrapCalls > 1) copy.customers[0].cash = {registered: true, state: ''};
        return copy;
      },
      webAppRegisterCashReceipts: () => ({defer: true})
    });
    await w.ui.bootstrap();
    await tick();
    await w.open();
    w.ids['settings-view-cash'].fire('click');
    await tick();
    w.chooseCustomerSelect('K9001');
    await tick();
    assert.equal(w.ids['cash-reg-submit'].disabled, false);
    w.ids['cash-reg-submit'].fire('click');
    await tick();
    w.ids['confirm-submit'].fire('click');
    await tick();
    const calls = w.registerCalls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args.length, 1);
    assert.deepEqual(Object.keys(plain(calls[0].args[0])).sort(), ['cashFolderId', 'customerId']);
    assert.deepEqual(plain(calls[0].args[0]),
      {customerId: 'K9001', cashFolderId: 'cash-folder-fake-1'});
    assert.equal(w.ids['settings-back'].disabled, true);
    assert.equal(w.ids['nav-import'].disabled, true);
    assert.equal(w.ids['settings-view-registration'].disabled, true);

    const beforeInspect = w.inspectCalls().length;
    w.pending[0].reply({ok: true, alreadyRegistered: false});
    await tick();
    await tick();
    assert.equal(w.namedCalls('webAppBootstrap').length, 2);
    assert.equal(w.inspectCalls().length, beforeInspect + 1);
    assert.equal(w.ui.state.cashRegRegistering, false);
    w.ids['settings-back'].fire('click');
    await tick();
    await w.select('K9001');
    assert.equal(w.ids['mode-cash'].disabled, false);

    const failed = world({webAppRegisterCashReceipts: {ok: false, code: 'CASH_ALREADY_REGISTERED'}});
    await failed.open();
    failed.ids['settings-view-cash'].fire('click');
    await tick();
    failed.chooseCustomerSelect('K9001');
    await tick();
    failed.ids['cash-reg-submit'].fire('click');
    await tick();
    failed.ids['confirm-submit'].fire('click');
    await tick();
    await tick();
    assert.equal(failed.ids.notice.textContent,
      'この顧客は別のフォルダで登録済みです。');
  });

  // cashui 22
  asyncTest('cashui 22: after customer registration the cash button opens the same customer', async () => {
    const w = world();
    await w.open();
    const folderButton = w.ui.el['registration-folder-list'].children.find((button) =>
      button.textContent.indexOf('架空 太郎') >= 0);
    assert.ok(folderButton, '顧客フォルダの行が無い');
    folderButton.fire('click');
    await tick();
    w.ids['registration-submit'].fire('click');
    await tick();
    w.ids['confirm-submit'].fire('click');
    await tick();
    await tick();
    await tick();
    assert.equal(w.ui.state.registrationNextCustomerId, 'K9001');
    assert.equal(w.ids['registration-next'].hidden, false);
    w.ids['registration-next-cash'].fire('click');
    await tick();
    assert.equal(w.ui.state.settingsView, 'cash');
    assert.equal(w.ui.state.cashRegCustomerId, 'K9001');
    assert.deepEqual(plain(w.inspectCalls().slice(-1)[0].args), ['K9001', null]);
  });

  // cashui 23
  asyncTest('cashui 23: names, folder names and summaries stay literal text', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    assert.equal(source.includes('innerHTML'), false);
    assert.equal(source.includes('insertAdjacentHTML'), false);
    assert.equal(source.includes('outerHTML'), false);
    assert.equal(source.includes('document.write'), false);

    const evilBootstrap = plain(BOOTSTRAP);
    evilBootstrap.customers[0].customerName = EVIL;
    const w = world({
      webAppBootstrap: evilBootstrap,
      webAppCashOverview: plain(overviewReply({folderName: EVIL}))
    }, {bootstrap: evilBootstrap});
    await w.select('K9001');
    await w.enterCash();
    assert.ok(w.ids['cash-overview'].textContent.indexOf(EVIL) >= 0);
    await w.start();
    assert.ok(w.bannerText().indexOf(EVIL) >= 0, w.bannerText());
    const tags = allTags(w.root, []);
    assert.equal(tags.indexOf('IMG'), -1);
    assert.equal(tags.indexOf('SCRIPT'), -1);
  });

  // cashui 24
  asyncTest('cashui 24: a cashbook URL that is not an https spreadsheet is never a link', async () => {
    const panel = world({webAppCashOverview: plain(overviewReply({
      cashbookUrl: 'javascript:alert(1)'
    }))});
    await panel.select('K9001');
    await panel.enterCash();
    assert.equal(panel.ui.el['cash-overview'].querySelectorAll('a').length, 0);

    const banner = world();
    await banner.select('K9001');
    await banner.enterCash();
    await banner.start();
    banner.ui.state.cashbookUrls['K9001'] = 'javascript:alert(1)';
    banner.responses.webAppCashStatus = plain({state: 'DONE', summary: '完了', startedAt: STARTED,
      finishedAt: FINISHED});
    await banner.tickAdvance(15000);
    assert.equal(banner.ui.el['cash-banner'].querySelectorAll('a').length, 0);
  });

  // cashui 25
  asyncTest('cashui 25: going to cash and back keeps the chosen folder, files and review inputs', async () => {
    const w = world();
    await w.select('K9001');
    w.ui.state.selectedFolderId = 'folder-fake-1';
    w.ui.state.files = [{fileId: 'file-1', fileName: '明細.csv', stateLabel: '取込待ち'}];
    w.ui.state.partnerInputs.set('review-1', {partner: '架空商店', checked: true});
    w.ui.renderSelection();
    await w.enterCash();
    await w.enterCard();
    assert.equal(w.ui.state.selectedFolderId, 'folder-fake-1');
    assert.equal(w.ui.state.files.length, 1);
    assert.deepEqual(plain(w.ui.state.partnerInputs.get('review-1')),
      {partner: '架空商店', checked: true});
  });

  // cashui 26
  asyncTest('cashui 26: a late bootstrap reply never brings a dismissed watch back', async () => {
    const w = world({webAppBootstrap: {defer: true}});
    await w.select('K9001');
    await w.enterCash();
    const lateBootstrap = w.ui.bootstrap();
    await tick();
    await w.start();
    w.responses.webAppCashStatus = plain({state: 'DONE', summary: '完了', startedAt: STARTED,
      finishedAt: FINISHED});
    await w.tickAdvance(15000);
    assert.equal(w.ui.state.cashRuns['K9001'].state, 'DONE');
    w.ui.el['cash-banner'].querySelectorAll('button')[0].fire('click');
    await tick();
    assert.equal(w.ui.el['cash-banner'].hidden, true);
    assert.equal(w.ui.state.cashRuns['K9001'], undefined);

    const statusBefore = w.statusCalls().length;
    w.pending[0].reply(plain(Object.assign({}, BOOTSTRAP, {
      customers: [Object.assign({}, BOOTSTRAP.customers[0],
        {cash: {registered: true, state: 'RUNNING'}})]
    })));
    await lateBootstrap;
    await tick();
    assert.equal(w.ui.state.cashRuns['K9001'], undefined);
    assert.equal(w.ui.state.customers[0].cash.state, 'DONE');
    assert.equal(w.statusCalls().length, statusBefore);
    assert.equal(w.intervals.size, 0);
    assert.equal(w.cashTag('架空 太郎'), '現金');
  });

  // cashui 27
  asyncTest('cashui 27: a late bootstrap reply keeps one watch and the newer state', async () => {
    const running = world({webAppBootstrap: {defer: true}});
    await running.select('K9001');
    await running.enterCash();
    const bootA = running.ui.bootstrap();
    await tick();
    await running.start();
    running.pending[0].reply(plain(Object.assign({}, BOOTSTRAP, {
      customers: [Object.assign({}, BOOTSTRAP.customers[0],
        {cash: {registered: true, state: 'DONE'}})]
    })));
    await bootA;
    await tick();
    assert.equal(Object.keys(running.ui.state.cashRuns).length, 1);
    assert.equal(running.ui.state.cashRuns['K9001'].state, 'RUNNING');
    assert.equal(running.ui.state.customers[0].cash.state, 'RUNNING');
    assert.equal(running.statusCalls().length, 0);

    const stale = world({webAppBootstrap: {defer: true}});
    await stale.select('K9001');
    await stale.enterCash();
    const bootB = stale.ui.bootstrap();
    await tick();
    await stale.start();
    stale.responses.webAppCashStatus = plain({state: 'DONE', summary: '完了', startedAt: STARTED,
      finishedAt: FINISHED});
    await stale.tickAdvance(15000);
    assert.equal(stale.ui.state.cashRuns['K9001'].state, 'DONE');
    const statusBefore = stale.statusCalls().length;
    stale.pending[0].reply(plain(Object.assign({}, BOOTSTRAP, {
      customers: [Object.assign({}, BOOTSTRAP.customers[0],
        {cash: {registered: true, state: 'RUNNING'}})]
    })));
    await bootB;
    await tick();
    assert.equal(Object.keys(stale.ui.state.cashRuns).length, 1);
    assert.equal(stale.ui.state.cashRuns['K9001'].state, 'DONE');
    assert.equal(stale.ui.state.customers[0].cash.state, 'DONE');
    assert.equal(stale.statusCalls().length, statusBefore);
    assert.equal(stale.cashTag('架空 太郎'), '現金');

    // bootstrap を呼んだ後に画面が何も知らないときは、返事の新しい状態に従う（seq の境目）。
    const fresh = world({webAppBootstrap: {defer: true}});
    await fresh.select('K9001');
    await fresh.enterCash();
    await fresh.start();
    fresh.responses.webAppCashStatus = plain({state: 'DONE', summary: '完了', startedAt: STARTED,
      finishedAt: FINISHED});
    await fresh.tickAdvance(15000);
    fresh.ui.el['cash-banner'].querySelectorAll('button')[0].fire('click');
    await tick();
    assert.equal(fresh.ui.state.cashRuns['K9001'], undefined);
    const statusBeforeFresh = fresh.statusCalls().length;
    fresh.responses.webAppCashStatus = plain({state: 'RUNNING', startedAt: STARTED});
    const bootC = fresh.ui.bootstrap();
    await tick();
    fresh.pending[0].reply(plain(Object.assign({}, BOOTSTRAP, {
      customers: [Object.assign({}, BOOTSTRAP.customers[0],
        {cash: {registered: true, state: 'RUNNING'}})]
    })));
    await bootC;
    await tick();
    assert.equal(fresh.ui.state.customers[0].cash.state, 'RUNNING');
    assert.equal(fresh.ui.state.cashRuns['K9001'].state, 'RUNNING');
    assert.equal(fresh.statusCalls().length, statusBeforeFresh + 1);
  });

  // cashui 28
  asyncTest('cashui 28: a poll that never returns still stops after two hours and takes a late DONE', async () => {
    const base = Date.parse('2026-12-02T09:00:00+09:00');
    const w = world({webAppCashStatus: {defer: true}}, {browser: {clock: true, now: base}});
    await w.select('K9001');
    await w.enterCash();
    await w.start();
    await w.tickAdvance(15000);
    assert.equal(w.pending.length, 1);
    assert.equal(w.ui.state.cashRuns['K9001'].inFlight, true);
    assert.equal(w.intervals.size, 1);
    w.setNow(base + 7200001);
    await w.tickAdvance(1);
    assert.equal(w.ui.state.cashRuns['K9001'].stalled, true);
    assert.ok(w.bannerText().indexOf('2 時間たっても終わりを確かめられません') >= 0, w.bannerText());
    assert.equal(w.intervals.size, 0);
    w.pending[0].reply(plain({state: 'DONE', summary: '完了', startedAt: STARTED,
      finishedAt: FINISHED}));
    await tick();
    assert.equal(w.ui.state.cashRuns['K9001'].stalled, false);
    assert.ok(w.bannerText().indexOf('完了：完了') >= 0, w.bannerText());
  });

  // cashui 29
  asyncTest('cashui 29: the stalled banner has no cashbook link but has the close button', async () => {
    const base = Date.parse('2026-12-02T09:00:00+09:00');
    const w = world({webAppCashStatus: {defer: true}}, {browser: {clock: true, now: base}});
    await w.select('K9001');
    await w.enterCash();
    assert.equal(w.ui.state.cashbookUrls['K9001'], BOOK_URL);
    await w.start();
    await w.tickAdvance(15000);
    w.setNow(base + 7200001);
    await w.tickAdvance(1);
    assert.ok(w.bannerText().indexOf('2 時間たっても終わりを確かめられません') >= 0, w.bannerText());
    assert.equal(w.ui.el['cash-banner'].querySelectorAll('a').length, 0);
    assert.equal(w.ui.el['cash-banner'].querySelectorAll('button').length, 1);
  });
};

if (require.main === module) {
  const tests = [];
  module.exports({assert: require('node:assert/strict'), test: (name, fn) => tests.push(fn)});
  Promise.resolve().then(() => tests[0]()).then(() => console.log('CASE_DONE'))
    .catch((error) => { console.error(error.stack); process.exitCode = 1; });
}
