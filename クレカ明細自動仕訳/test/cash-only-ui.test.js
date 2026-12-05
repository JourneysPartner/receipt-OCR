'use strict';

/**
 * 現金だけの顧客の画面（仕様 `spec_cash_stage2.md` §5 の cashonlyui 1〜18）。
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

  const STARTED = '2026-12-02T09:05:00+09:00';
  const FINISHED = '2026-12-02T09:20:00+09:00';
  const EVIL = '<img src=x onerror=alert(1)>';

  const CARD_ONLY = {customerId: 'K9001', customerName: '架空 太郎', customerCategory: 'INDIVIDUAL',
    canImport: true, cash: {registered: false, state: ''}};
  const CARD_CASH = {customerId: 'K9002', customerName: '架空 花子', customerCategory: 'INDIVIDUAL',
    canImport: true, cash: {registered: true, state: ''}};
  const NON_ASSIGNEE = {customerId: 'K9003', customerName: '架空 担当外',
    customerCategory: 'INDIVIDUAL', canImport: false, cash: {registered: false, state: ''}};
  const CASH_ONLY = {customerId: 'C9001', customerName: '架空 現金',
    customerCategory: 'INDIVIDUAL', canImport: false, cashOnly: true,
    cash: {registered: true, state: ''}};

  const BOOTSTRAP = {
    actor: 'owner@example.invalid',
    isOwner: true,
    version: 'v-fake',
    importLanes: 1,
    maxFilesPerImport: 6,
    customers: [CARD_ONLY, CARD_CASH, NON_ASSIGNEE, CASH_ONLY]
  };

  const START = {
    ready: true,
    missing: [],
    categories: [{key: 'INDIVIDUAL', label: '個人', enabled: true},
      {key: 'CORPORATE', label: '法人', enabled: false}],
    customerFolders: [
      {folderId: 'folder-taro', folderName: '【代※現金シート】架空 太郎',
        displayName: '架空 太郎', registered: false},
      {folderId: 'folder-hana', folderName: '架空 花子', displayName: '架空 花子',
        registered: false},
      {folderId: 'folder-cash', folderName: '架空 現金', displayName: '架空 現金',
        registered: false, cashOnlyRegistered: false}
    ]
  };

  function readyNoCash(overrides) {
    return Object.assign({
      status: 'READY',
      path: ['☆資料共有フォルダ', '令和8年分', '経費', 'クレジットカード支払い分'],
      statementFolderId: 'stmt-1',
      yearFolderId: 'year-1',
      reiwaYear: 8,
      fiscalYear: 2026,
      cardFolders: ['AUPAY', 'JCB'],
      proposedName: '架空 太郎',
      nameProblem: null,
      folderProblem: null,
      contract: {
        status: 'MATCHED',
        tabName: 'R8.契約内容',
        matchedCustomerId: 'K9002',
        entries: [{customerId: 'K9002', name: '架空 太郎', usable: true, problem: null}]
      }
    }, overrides || {});
  }

  function cashFound(overrides) {
    return Object.assign({
      status: 'FOUND',
      cashFolderId: 'folder-cash-1',
      name: '現金使用分レシート',
      monthFolders: ['1月', '2月']
    }, overrides || {});
  }

  function cashOnlyReady(overrides) {
    return Object.assign({
      status: 'READY',
      cashOnly: true,
      path: ['☆資料共有フォルダ', '令和8年分', '経費'],
      pathIds: ['folder-expense'],
      accountingFolderId: 'folder-expense',
      statementFolderId: '',
      reiwaYear: 8,
      fiscalYear: 2026,
      statementChoices: [{id: 'folder-card', name: 'クレジットカード支払い分'}],
      proposedName: '架空 現金',
      nameProblem: null,
      folderProblem: null,
      alreadyRegistered: false,
      contract: {
        status: 'MATCHED',
        tabName: 'R8.契約内容',
        matchedCustomerId: 'C9001',
        entries: [{customerId: 'C9001', name: '架空 現金', usable: true, problem: null}]
      },
      cash: cashFound()
    }, overrides || {});
  }

  function overviewReply(overrides) {
    return Object.assign({
      ok: true,
      folderName: '現金使用分レシート',
      pending: 3,
      excluded: 1,
      tooMany: false,
      months: [{name: '1月', pending: 2, excluded: 0}],
      review: {available: true, untouched: 2, remaining: 1,
        months: [{name: '1月', untouched: 2, remaining: 1}]},
      cashbookUrl: 'https://docs.google.com/spreadsheets/d/BOOKFAKE0001/edit',
      last: {state: 'NONE', summary: '', startedAt: '', finishedAt: ''},
      link: 'OK'
    }, overrides || {});
  }

  function world(options) {
    const opts = options || {};
    const bootstrap = opts.bootstrap || BOOTSTRAP;
    const responses = Object.assign({
      webAppBootstrap: plain(bootstrap),
      webAppListFolder: {kind: 'FOLDERS', folders: []},
      webAppListDestinations: {destinations: []},
      webAppListReviews: {reviews: [], partnerTotal: 0, otherReviews: [], otherTotal: 0},
      webAppPartnerNames: {active: [], retired: []},
      webAppCashOverview: plain(overviewReply()),
      webAppCashStatus: plain({state: 'NONE', startedAt: ''}),
      webAppStartCashRun: plain({ok: true, state: 'RUNNING', startedAt: STARTED}),
      webAppRegistrationStart: plain(START),
      webAppRegistrationInspect: plain(readyNoCash()),
      webAppRegisterCustomer: plain({ok: true, customerId: 'K9002', customerName: '架空 太郎',
        rowNumber: 3, alreadyRegistered: false}),
      webAppRegisterCashReceipts: {ok: true, alreadyRegistered: false},
      webAppRegisterCashOnly: {ok: true, customerId: 'C9001', customerName: '架空 現金',
        alreadyRegistered: false}
    }, opts.responses || {});
    const w = browserWorld(responses, opts.browser || {});
    const steps = new w.Node('div');
    steps.className = 'steps';
    w.root.appendChild(steps);
    const workspace = new w.Node('main');
    workspace.className = 'workspace';
    w.root.appendChild(workspace);
    w.ui.el['settings-panel'].hidden = true;
    w.ui.state.isOwner = bootstrap.isOwner === true;
    w.ui.state.actor = bootstrap.actor || '';
    w.ui.state.version = bootstrap.version || '';
    w.ui.state.importLanes = bootstrap.importLanes || 1;
    w.ui.state.maxFilesPerImport = bootstrap.maxFilesPerImport || 6;
    w.ui.state.customers = plain(opts.customers || bootstrap.customers || []);
    w.stepsNode = steps;
    w.workspaceNode = workspace;
    w.responses = responses;
    w.callsOf = (name) => w.calls.filter((call) => call.name === name);
    w.callNames = () => w.calls.map((call) => call.name);
    w.notice = () => w.ids.notice.textContent;
    w.select = async (customerId) => {
      await w.ui.chooseCustomer(customerId);
      await tick();
      await tick();
    };
    w.enterCash = async () => {
      w.ids['mode-cash'].fire('click');
      await tick();
      await tick();
    };
    w.open = async () => {
      w.ids['nav-settings'].fire('click');
      await tick();
      await tick();
    };
    w.buttons = (id) => w.ids[id].children.filter((child) => child.tagName === 'BUTTON');
    w.button = (id, text) => w.buttons(id).filter((button) =>
      button.textContent.indexOf(text) >= 0)[0] || null;
    w.pickFolder = async (name) => {
      const button = w.button('registration-folder-list', name);
      assert.ok(button, 'folder button ' + name);
      button.fire('click');
      await tick();
      await tick();
    };
    w.typeName = async (value) => {
      w.ids['registration-name'].value = value;
      w.ids['registration-name'].fire('input');
      await tick();
    };
    w.submit = async () => {
      w.ids['registration-submit'].fire('click');
      await tick();
      w.ids['confirm-submit'].fire('click');
      await tick();
      await tick();
      await tick();
    };
    w.customerButton = (name) => w.ui.el['customer-list'].children.find((button) =>
      button.children[0] && button.children[0].textContent === name) || null;
    return w;
  }

  function descendants(node, out) {
    node.children.forEach((child) => { out.push(child); descendants(child, out); });
    return out;
  }

  function tags(w, name) {
    const button = w.customerButton(name);
    assert.ok(button, 'customer ' + name);
    return button.children[1].children.map((child) => ({className: child.className,
      text: child.textContent}));
  }

  function checkboxIn(node) {
    return descendants(node, []).find((child) =>
      child.tagName === 'INPUT' && child.type === 'checkbox') || null;
  }

  function textOf(id) {
    return id.textContent;
  }

  // cashonlyui 1
  asyncTest('cashonlyui 1: 札は種別・クレカ・記帳不可・現金の順で、現金だけは現金だけ', async () => {
    const w = world();
    await tick();
    w.ui.renderSelection();
    assert.deepEqual(tags(w, '架空 太郎'), [
      {className: 'tag', text: '個人事業主'},
      {className: 'tag card', text: 'クレカ'}
    ]);
    assert.deepEqual(tags(w, '架空 花子'), [
      {className: 'tag', text: '個人事業主'},
      {className: 'tag card', text: 'クレカ'},
      {className: 'tag cash', text: '現金'}
    ]);
    assert.deepEqual(tags(w, '架空 担当外'), [
      {className: 'tag', text: '個人事業主'},
      {className: 'tag card', text: 'クレカ'},
      {className: 'tag warning', text: '記帳不可'}
    ]);
    assert.deepEqual(tags(w, '架空 現金'), [
      {className: 'tag', text: '個人事業主'},
      {className: 'tag cash', text: '現金'}
    ]);
    // CSS は足すだけで、今の tag の見た目を壊さない。
    assert.ok(w.ui.el['customer-list'].textContent.indexOf('クレカ') >= 0);
  });

  // cashonlyui 2
  asyncTest('cashonlyui 2: 現金だけの顧客は現金の画面でクレカの入口を呼ばない', async () => {
    const w = world();
    await tick();
    const before = w.calls.length;
    await w.select('C9001');
    assert.deepEqual(w.calls.slice(before).map((call) => call.name), ['webAppCashOverview']);
    assert.equal(w.ui.state.cashMode, 'cash');
    assert.equal(w.ui.state.selectedCashOnly, true);
    assert.equal(w.workspaceNode.className, 'workspace cash-mode');
    assert.equal(w.ui.el['cash-panel'].hidden, false);
    assert.equal(w.callsOf('webAppListFolder').length, 0);
    assert.equal(w.callsOf('webAppListReviews').length, 0);
    assert.equal(w.callsOf('webAppCashOverview').length, 1);
    assert.equal(w.ids['mode-card'].disabled, true);
    assert.equal(w.ids['mode-cash-note'].textContent,
      'クレカの登録がありません（顧客一覧への登録で足せます）');
    // 押せない［クレカ明細］は何もしない。
    w.ui.chooseCashMode('card');
    assert.equal(w.ui.state.cashMode, 'cash');
  });

  // cashonlyui 3
  asyncTest('cashonlyui 3: クレカの顧客は今までどおりの呼び出しの列', async () => {
    const w = world();
    await tick();
    const before = w.calls.length;
    await w.select('K9001');
    assert.equal(w.ui.state.selectedCashOnly, false);
    assert.equal(w.ui.state.cashMode, 'card');
    const calls = w.calls.slice(before);
    assert.deepEqual(calls.map((call) => call.name),
      ['webAppListFolder', 'webAppListReviews']);
    assert.equal(String(calls[0].args[0]), 'K9001');
    assert.equal(String(calls[1].args[0]), 'K9001');
    assert.equal(w.callsOf('webAppCashOverview').length, 0);
  });

  // cashonlyui 4
  asyncTest('cashonlyui 4: 出納帳の link の 4 つの見え方と、止める 2 つ', async () => {
    const cases = [
      {link: 'OK', hidden: true, text: '', disabled: false, reason: ''},
      {link: 'UNMARKED', hidden: false,
        text: '出納帳にこの顧客の印がまだありません。次の［記帳を実行］のときに付けます。',
        disabled: false, reason: ''},
      {link: 'MISMATCH', hidden: false,
        text: '出納帳がこの顧客のものと確かめられません。記帳はできません。',
        disabled: true, reason: '出納帳がこの顧客のものと確かめられません。記帳はできません。'},
      {link: 'UNREADABLE', hidden: false, text: '出納帳を開けませんでした。',
        disabled: true, reason: '出納帳を開けませんでした。'}
    ];
    for (const expected of cases) {
      const w = world({responses: {
        webAppCashOverview: plain(overviewReply({link: expected.link}))
      }});
      await tick();
      await w.select('K9002');
      await w.enterCash();
      assert.equal(w.ui.el['cash-link'].hidden, expected.hidden, expected.link);
      assert.equal(w.ui.el['cash-link'].textContent, expected.text, expected.link);
      assert.equal(w.ids['cash-start'].disabled, expected.disabled, expected.link);
      assert.equal(w.ids['cash-start-reason'].textContent, expected.reason, expected.link);
    }
  });

  // cashonlyui 5
  asyncTest('cashonlyui 5: freee のカード名の選択に現金だけの顧客を出さない', async () => {
    const w = world();
    await tick();
    w.ui.openSettings();
    await tick();
    const freee = w.ids['freee-card-customer'].options.map((option) => option.value);
    assert.equal(freee.indexOf('C9001'), -1);
    assert.ok(freee.indexOf('K9001') >= 0);
    // 「現金レシートの登録」の選択には今のまま出す。
    const cashReg = w.ids['cash-reg-customer'].options.map((option) => option.value);
    assert.ok(cashReg.indexOf('C9001') >= 0);
  });

  // cashonlyui 6
  asyncTest('cashonlyui 6: cash なしの下調べは今と同じ画面・同じ呼び出し', async () => {
    const w = world();
    await w.open();
    await w.pickFolder('架空 太郎');
    assert.equal(w.ui.el['registration-cash'].hidden, true);
    assert.equal(w.ui.el['registration-cash'].textContent, '');
    assert.equal(w.ids['registration-statement-cards'].textContent, 'AUPAYJCB');
    assert.equal(w.ids['registration-statement-message'].textContent, '');
    assert.equal(w.ids['registration-statement-choices'].textContent, '');
    const inspects = w.callsOf('webAppRegistrationInspect');
    assert.equal(inspects.length, 1);
    assert.equal(inspects[0].args[0], 'folder-taro');
    assert.deepEqual(plain(inspects[0].args[1]), {});
    assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 0);
  });

  // cashonlyui 7
  asyncTest('cashonlyui 7: クレカ＋現金はチェックありでクレカの後に現金を登録する', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()}))
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    assert.equal(w.ui.el['registration-cash'].hidden, false);
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf(
      '現金のフォルダ：現金使用分レシート（月のフォルダ 2 個）') >= 0);
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf(
      '作る出納帳：架空 太郎_現金出納帳_2026') >= 0);
    const checkbox = checkboxIn(w.ui.el['registration-cash']);
    assert.ok(checkbox);
    assert.equal(checkbox.checked, true);
    w.ids['registration-submit'].fire('click');
    await tick();
    const intro = w.ids['confirm-intro'].textContent;
    assert.ok(intro.indexOf('続けて現金レシート（フォルダ「現金使用分レシート」、出納帳「架空 太郎_現金出納帳_2026」）も登録します。') >= 0,
      intro);
    w.ids['confirm-submit'].fire('click');
    await tick();
    await tick();
    await tick();
    const names = w.callNames().filter((name) => name === 'webAppRegisterCustomer' ||
      name === 'webAppRegisterCashReceipts');
    assert.deepEqual(names, ['webAppRegisterCustomer', 'webAppRegisterCashReceipts']);
    const cashCall = w.callsOf('webAppRegisterCashReceipts')[0];
    assert.deepEqual(plain(cashCall.args[0]),
      {customerId: 'K9002', cashFolderId: 'folder-cash-1'});
    assert.ok(w.notice().indexOf('現金レシートも登録しました。') >= 0, w.notice());
    assert.equal(w.ids['registration-next-cash'].hidden, true);
  });

  // cashonlyui 7b
  asyncTest('cashonlyui 7b: チェックを外すと現金を呼ばない', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()}))
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    const checkbox = checkboxIn(w.ui.el['registration-cash']);
    assert.ok(checkbox);
    checkbox.checked = false;
    checkbox.fire('change');
    await tick();
    await w.submit();
    assert.equal(w.callsOf('webAppRegisterCustomer').length, 1);
    assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 0);
    assert.equal(w.notice().indexOf('現金レシートも登録しました。'), -1);
    assert.equal(w.ids['registration-next-cash'].hidden, false);
  });

  // cashonlyui 7c
  asyncTest('cashonlyui 7c: クレカの登録が失敗したら現金を呼ばない', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()})),
      webAppRegisterCustomer: {ok: false, code: 'SOMETHING_NEW'}
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    await w.submit();
    assert.equal(w.callsOf('webAppRegisterCustomer').length, 1);
    assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 0);
    assert.ok(w.notice().indexOf('SOMETHING_NEW') >= 0, w.notice());
  });

  // cashonlyui 7d
  asyncTest('cashonlyui 7d: 現金の登録が失敗してもクレカは残り、続ける案内を出す', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()})),
      webAppRegisterCashReceipts: {ok: false, code: 'CASH_ALREADY_REGISTERED'}
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    await w.submit();
    assert.equal(w.callsOf('webAppRegisterCustomer').length, 1);
    assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 1);
    assert.ok(w.notice().indexOf('現金レシートは登録できませんでした') >= 0, w.notice());
    assert.ok(w.notice().indexOf('［続けて現金レシートを登録］から続けられます。') >= 0,
      w.notice());
    assert.equal(w.ids['registration-next-cash'].hidden, false);
  });

  // cashonlyui 8
  asyncTest('cashonlyui 8: 出納帳の名前は名前の欄と一緒に変わる', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()}))
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    await w.typeName('新しい顧客名');
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf(
      '作る出納帳：新しい顧客名_現金出納帳_2026') >= 0,
      w.ui.el['registration-cash'].textContent);
  });

  // cashonlyui 9
  asyncTest('cashonlyui 9: 現金だけで登録済みの顧客 ID と違うと押せない', async () => {
    const contract = {
      status: 'MULTIPLE',
      tabName: 'R8.契約内容',
      entries: [
        {customerId: 'K9002', name: '架空 太郎', usable: true, problem: null},
        {customerId: 'K9010', name: '架空 予備', usable: true, problem: null}
      ]
    };
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: {
        status: 'REGISTERED', registeredCustomerId: 'K9002', cashFolderName: '現金使用分レシート'
      }, contract: contract}))
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    assert.equal(w.ids['registration-contract-section'].hidden, false);
    const other = w.button('registration-contract-list', 'K9010');
    assert.ok(other);
    other.fire('click');
    await tick();
    assert.equal(w.ids['registration-submit'].disabled, true);
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf(
      '現金だけで登録した顧客 ID と違います') >= 0);
    const same = w.button('registration-contract-list', 'K9002');
    assert.ok(same);
    same.fire('click');
    await tick();
    assert.equal(w.ids['registration-submit'].disabled, false);
    await w.submit();
    assert.equal(w.callsOf('webAppRegisterCustomer').length, 1);
    assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 0);
  });

  // cashonlyui 10
  asyncTest('cashonlyui 10: 現金だけの登録は 5 つの鍵ちょうどを送る', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(cashOnlyReady())
    }});
    await w.open();
    await w.pickFolder('架空 現金');
    assert.equal(w.ui.el['registration-cash'].hidden, false);
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf(
      '現金のフォルダ：現金使用分レシート（月のフォルダ 2 個）') >= 0);
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf(
      '作る出納帳：架空 現金_現金出納帳_2026') >= 0);
    assert.equal(w.ids['registration-submit'].disabled, false);
    w.ids['registration-submit'].fire('click');
    await tick();
    const intro = w.ids['confirm-intro'].textContent;
    assert.equal(intro, '架空 現金 を現金だけの顧客として登録します。フォルダ「現金使用分レシート」を使い、出納帳「架空 現金_現金出納帳_2026」を雛形から作ります。');
    w.ids['confirm-submit'].fire('click');
    await tick();
    await tick();
    await tick();
    const calls = w.callsOf('webAppRegisterCashOnly');
    assert.equal(calls.length, 1);
    const request = plain(calls[0].args[0]);
    assert.deepEqual(Object.keys(request).sort(),
      ['accountingFolderId', 'cashFolderId', 'customerFolderId', 'customerId', 'customerName']);
    assert.deepEqual(request, {
      customerFolderId: 'folder-cash',
      accountingFolderId: 'folder-expense',
      cashFolderId: 'folder-cash-1',
      customerId: 'C9001',
      customerName: '架空 現金'
    });
    assert.ok(w.notice().indexOf('現金だけの顧客として登録しました（架空 現金・C9001）。') >= 0,
      w.notice());
    assert.equal(w.callsOf('webAppRegisterCustomer').length, 0);
    assert.equal(w.ids['registration-next'].hidden, true);
  });

  // cashonlyui 10b
  asyncTest('cashonlyui 10b: 現金だけの候補からクレカの明細フォルダを選び直せる', async () => {
    let count = 0;
    const w = world({responses: {
      webAppRegistrationInspect: () => {
        count += 1;
        return count === 1 ? plain(cashOnlyReady()) : plain(readyNoCash());
      }
    }});
    await w.open();
    await w.pickFolder('架空 現金');
    const button = w.button('registration-cash', 'クレジットカード支払い分');
    assert.ok(button);
    button.fire('click');
    await tick();
    await tick();
    const calls = w.callsOf('webAppRegistrationInspect');
    assert.equal(calls.length, 2);
    assert.deepEqual(plain(calls[1].args[1]), {statement: 'folder-card'});
  });

  // cashonlyui 10c
  asyncTest('cashonlyui 10c: 現金だけの経費で現金のフォルダを選び直せる', async () => {
    let count = 0;
    const choice = {
      status: 'NEED_CHOICE', stage: 'cash', stageLabel: '現金', cashOnly: true,
      path: ['☆資料共有フォルダ', '令和8年分', '経費'],
      choices: [{id: 'cash-a', name: '現金A'}, {id: 'cash-b', name: '現金B'}]
    };
    const w = world({responses: {
      webAppRegistrationInspect: () => {
        count += 1;
        return count === 1 ? plain(choice) : plain(cashOnlyReady());
      }
    }});
    await w.open();
    await w.pickFolder('架空 現金');
    assert.equal(w.ids['registration-statement-message'].textContent, '現金を選んでください');
    const button = w.button('registration-statement-choices', '現金B');
    assert.ok(button);
    button.fire('click');
    await tick();
    await tick();
    const calls = w.callsOf('webAppRegistrationInspect');
    assert.equal(calls.length, 2);
    assert.deepEqual(plain(calls[1].args[1]), {cash: 'cash-b'});
  });

  // cashonlyui 10d
  asyncTest('cashonlyui 10d: 現金だけで登録済みなら押せない', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(cashOnlyReady({alreadyRegistered: true}))
    }});
    await w.open();
    await w.pickFolder('架空 現金');
    assert.equal(w.ids['registration-submit'].disabled, true);
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf('登録済みです') >= 0);
  });

  // cashonlyui 11
  asyncTest('cashonlyui 11: 古い下調べの返事は使わない', async () => {
    const later = plain(cashOnlyReady());
    later.proposedName = '架空 花子';
    const inspect = (folderId) => folderId === 'folder-cash' ? {defer: true} : later;
    const w = world({responses: {webAppRegistrationInspect: inspect}});
    await w.open();
    w.button('registration-folder-list', '架空 現金').fire('click');
    await tick();
    assert.equal(w.pending.length, 1);
    // 下調べの最中でも選び直せる。
    w.button('registration-folder-list', '架空 花子').fire('click');
    await tick();
    await tick();
    assert.equal(w.ui.state.registrationFolderId, 'folder-hana');
    assert.equal(w.ui.state.registrationName, '架空 花子');
    // 先の返事が後から来ても使わない。
    w.pending[0].reply(plain(cashOnlyReady()));
    await tick();
    assert.equal(w.ui.state.registrationFolderId, 'folder-hana');
    assert.equal(w.ui.state.registrationName, '架空 花子');
    assert.equal(w.ids['registration-statement-path'].textContent,
      '☆資料共有フォルダ › 令和8年分 › 経費');
  });

  // cashonlyui 12
  asyncTest('cashonlyui 12: 悪い文字の名前は textContent で出し HTML にしない', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    assert.equal(source.includes('innerHTML'), false);
    const ready = plain(cashOnlyReady());
    ready.proposedName = EVIL + '架空 悪';
    ready.contract.entries = [{customerId: 'C9001', name: EVIL + '架空 悪', usable: true,
      problem: null}];
    ready.cash.name = EVIL + '現金';
    const start = plain(START);
    start.customerFolders = [{folderId: 'folder-evil', folderName: '【' + EVIL + '】架空 悪',
      displayName: EVIL + '架空 悪', registered: false}];
    const w = world({responses: {
      webAppRegistrationStart: plain(start), webAppRegistrationInspect: ready
    }});
    await w.open();
    const folder = w.button('registration-folder-list', EVIL);
    assert.ok(folder);
    folder.fire('click');
    await tick();
    await tick();
    assert.ok(w.ids['registration-name'].value.indexOf(EVIL) >= 0);
    assert.ok(w.ids['registration-contract-summary'].textContent.indexOf(EVIL) >= 0);
    assert.ok(w.ui.el['registration-cash'].textContent.indexOf(EVIL) >= 0);
    const tagsFound = descendants(w.root, []).map((child) => child.tagName);
    assert.equal(tagsFound.indexOf('IMG'), -1);
    assert.equal(tagsFound.indexOf('SCRIPT'), -1);
  });

  // cashonlyui 13
  asyncTest('cashonlyui 13: 登録中はボタン・顧客フォルダ・段のボタン・チェックを押せない', async () => {
    const cardWorld = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()})),
      webAppRegisterCustomer: () => ({defer: true})
    }});
    await cardWorld.open();
    await cardWorld.pickFolder('架空 太郎');
    cardWorld.ids['registration-submit'].fire('click');
    await tick();
    cardWorld.ids['confirm-submit'].fire('click');
    await tick();
    assert.equal(cardWorld.ids['registration-submit'].disabled, true);
    assert.equal(cardWorld.button('registration-folder-list', '架空 太郎').disabled, true);
    assert.equal(checkboxIn(cardWorld.ui.el['registration-cash']).disabled, true);
    const pendingCard = cardWorld.pending.filter((item) => item.name === 'webAppRegisterCustomer')[0];
    assert.ok(pendingCard);
    pendingCard.reply({ok: true, customerId: 'K9002', customerName: '架空 太郎'});
    await tick();
    await tick();

    const cashWorld = world({responses: {
      webAppRegistrationInspect: plain(cashOnlyReady()),
      webAppRegisterCashOnly: () => ({defer: true})
    }});
    await cashWorld.open();
    await cashWorld.pickFolder('架空 現金');
    cashWorld.ids['registration-submit'].fire('click');
    await tick();
    cashWorld.ids['confirm-submit'].fire('click');
    await tick();
    assert.equal(cashWorld.ids['registration-submit'].disabled, true);
    assert.equal(cashWorld.button('registration-folder-list', '架空 現金').disabled, true);
    assert.equal(cashWorld.button('registration-cash', 'クレジットカード支払い分').disabled, true);
    const pendingCash = cashWorld.pending.filter((item) => item.name === 'webAppRegisterCashOnly')[0];
    assert.ok(pendingCash);
    pendingCash.reply({ok: true, customerId: 'C9001', customerName: '架空 現金'});
    await tick();
    await tick();
  });

  // cashonlyui 14
  asyncTest('cashonlyui 14: 後でクレカを足した顧客は次の bootstrap でクレカの入口を読む', async () => {
    let customers = [plain(CASH_ONLY)];
    const w = world({
      bootstrap: Object.assign({}, BOOTSTRAP, {customers: customers}),
      responses: {
        webAppBootstrap: () => plain(Object.assign({}, BOOTSTRAP, {customers: customers}))
      }
    });
    await tick();
    await w.select('C9001');
    assert.equal(w.callsOf('webAppListFolder').length, 0);
    assert.equal(w.callsOf('webAppListReviews').length, 0);
    assert.equal(w.ids['mode-card'].disabled, true);
    // 現金だけのままなら読まない。
    await w.ui.bootstrap();
    await tick();
    assert.equal(w.callsOf('webAppListFolder').length, 0);
    assert.equal(w.callsOf('webAppListReviews').length, 0);
    // 同じ顧客が現金だけでなくなった。
    customers = [plain(Object.assign({}, CASH_ONLY, {cashOnly: undefined, canImport: true}))];
    delete customers[0].cashOnly;
    await w.ui.bootstrap();
    await tick();
    await tick();
    assert.equal(w.ui.state.selectedCashOnly, false);
    assert.equal(w.callsOf('webAppListFolder').length, 1);
    assert.equal(w.callsOf('webAppListReviews').length, 1);
    assert.equal(String(w.callsOf('webAppListFolder')[0].args[0]), 'C9001');
    assert.equal(String(w.callsOf('webAppListReviews')[0].args[0]), 'C9001');
    assert.equal(w.ids['mode-card'].disabled, false);
  });

  // cashonlyui 15
  asyncTest('cashonlyui 15: 明細の段の候補に「現金」があれば注を 1 行出す', async () => {
    const withCash = {status: 'NEED_CHOICE', stage: 'statement', stageLabel: '明細',
      path: ['☆資料共有フォルダ', '令和8年分', '経費'],
      choices: [{id: 'stmt-a', name: 'クレジットカード'}, {id: 'stmt-b', name: '現金使用分'}]};
    const withoutCash = plain(withCash);
    withoutCash.choices = [{id: 'stmt-a', name: 'クレジットカード'}, {id: 'stmt-b', name: 'カードB'}];
    const one = world({responses: {webAppRegistrationInspect: plain(withCash)}});
    await one.open();
    await one.pickFolder('架空 太郎');
    const note = one.ids['registration-statement-choices'].children.filter((child) =>
      child.className === 'muted').map((child) => child.textContent);
    assert.deepEqual(note, ['「現金」を含むフォルダは現金レシート用です。クレカの明細フォルダを選んでください。']);
    const two = world({responses: {webAppRegistrationInspect: plain(withoutCash)}});
    await two.open();
    await two.pickFolder('架空 太郎');
    const noNote = two.ids['registration-statement-choices'].children.filter((child) =>
      child.className === 'muted').map((child) => child.textContent);
    assert.deepEqual(noNote, []);
  });

  // cashonlyui 16
  asyncTest('cashonlyui 16: 現金だけの登録の失敗は現金の文と今の文の両方で出す', async () => {
    const known = world({responses: {
      webAppRegistrationInspect: plain(cashOnlyReady()),
      webAppRegisterCashOnly: {ok: false, code: 'CASH_ONLY_ALREADY_REGISTERED'}
    }});
    await known.open();
    await known.pickFolder('架空 現金');
    await known.submit();
    assert.equal(known.notice(), 'この顧客フォルダ（または経費のフォルダ）は、別の現金だけの顧客として登録済みか、登録の途中です。');
    const unknown = world({responses: {
      webAppRegistrationInspect: plain(cashOnlyReady()),
      webAppRegisterCashOnly: {ok: false, code: 'ID_NOT_IN_CONTRACT'}
    }});
    await unknown.open();
    await unknown.pickFolder('架空 現金');
    await unknown.submit();
    assert.ok(unknown.notice().indexOf('この顧客 ID は別表にありません。') >= 0, unknown.notice());
    assert.equal(unknown.notice().indexOf('コード:'), -1);
  });

  // cashonlyui 17
  asyncTest('cashonlyui 17: 現金だけにクレカを足した後は［続けて現金レシートを登録］を出さない', async () => {
    const registered = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: {
        status: 'REGISTERED', registeredCustomerId: 'K9002', cashFolderName: '現金使用分レシート'
      }}))
    }});
    await registered.open();
    await registered.pickFolder('架空 太郎');
    await registered.submit();
    assert.equal(registered.ids['registration-next'].hidden, false);
    assert.equal(registered.ids['registration-next-cash'].hidden, true);
    const plainCash = world({
      bootstrap: Object.assign({}, BOOTSTRAP, {customers: [CARD_ONLY]}),
      responses: {webAppRegistrationInspect: plain(readyNoCash())}
    });
    await plainCash.open();
    await plainCash.pickFolder('架空 太郎');
    await plainCash.submit();
    assert.equal(plainCash.ids['registration-next'].hidden, false);
    assert.equal(plainCash.ids['registration-next-cash'].hidden, false);
  });

  // cashonlyui 18
  asyncTest('cashonlyui 18: link が MISMATCH ならボタンを飛ばしても記帳を始めない', async () => {
    const w = world({responses: {
      webAppCashOverview: plain(overviewReply({link: 'MISMATCH'}))
    }});
    await tick();
    await w.select('K9002');
    await w.enterCash();
    assert.equal(w.ids['cash-start'].disabled, true);
    w.ids['cash-start'].fire('click');
    await tick();
    // 押せないボタンの click は届かないので、handler を直接呼んで止めも見る。
    const running = w.ui.startCashRunFromPanel();
    await tick();
    w.ids['confirm-submit'].fire('click');
    await tick();
    await tick();
    await running;
    assert.equal(w.callsOf('webAppStartCashRun').length, 0);
  });

  // cashonlyui 19
  asyncTest('cashonlyui 19: 現金の呼出しが例外でもクレカは残り、続ける案内を出す', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()})),
      webAppRegisterCashReceipts: () => { throw new Error('現金のサーバーが落ちました'); }
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    const bootstrapBefore = w.callsOf('webAppBootstrap').length;
    await w.submit();
    assert.equal(w.callsOf('webAppRegisterCustomer').length, 1);
    assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 1);
    assert.ok(w.notice().indexOf('現金レシートは登録できませんでした') >= 0, w.notice());
    assert.ok(w.notice().indexOf('［続けて現金レシートを登録］から続けられます。') >= 0,
      w.notice());
    assert.ok(w.callsOf('webAppBootstrap').length > bootstrapBefore,
      'bootstrap: ' + bootstrapBefore + ' -> ' + w.callsOf('webAppBootstrap').length);
    assert.equal(w.ids['registration-next'].hidden, false);
    assert.equal(w.ids['registration-next-cash'].hidden, false);
    assert.equal(w.ui.state.registrationRegistering, false);
  });

  // cashonlyui 20
  asyncTest('cashonlyui 20: 登録中の錠はクレカと現金の両方の呼出しを覆う', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()})),
      webAppRegisterCashReceipts: () => ({defer: true})
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    w.ids['registration-submit'].fire('click');
    await tick();
    w.ids['confirm-submit'].fire('click');
    await tick();
    await tick();
    assert.equal(w.ui.state.registrationRegistering, true);
    assert.equal(w.ids['registration-submit'].disabled, true);
    assert.equal(w.button('registration-folder-list', '架空 太郎').disabled, true);
    assert.equal(checkboxIn(w.ui.el['registration-cash']).disabled, true);
    const pendingCash = w.pending.filter((item) =>
      item.name === 'webAppRegisterCashReceipts')[0];
    assert.ok(pendingCash, 'webAppRegisterCashReceipts を待っている');
    pendingCash.reply({ok: true});
    await tick();
    await tick();
    assert.equal(w.ui.state.registrationRegistering, false);
    assert.ok(w.notice().indexOf('現金レシートも登録しました。') >= 0, w.notice());
  });

  // cashonlyui 21
  asyncTest('cashonlyui 21: 現金が FOUND でなければチェックも現金の呼出しも出さない', async () => {
    const cases = [
      {name: 'NEED_CHOICE',
        cash: {status: 'NEED_CHOICE', choices: [{id: 'cash-a', name: '現金A'},
          {id: 'cash-b', name: '現金B'}]},
        texts: ['現金のフォルダが 2 個あります。使うフォルダを選んでください（選ばなければクレカだけ登録します）']},
      {name: 'NONE', cash: {status: 'NONE'},
        texts: ['現金のフォルダはありません（クレカだけ登録します）']},
      {name: 'NOT_READY', cash: {status: 'NOT_READY', missing: ['CASH_TEMPLATE_ID']},
        texts: ['クレカだけ登録します', 'CASH_TEMPLATE_ID']},
      {name: 'STOPPED', cash: {status: 'STOPPED', code: 'CASH_TAB_INVALID'},
        texts: ['クレカだけ登録します'], absent: ['undefined']}
    ];
    for (const item of cases) {
      const w = world({responses: {
        webAppRegistrationInspect: plain(readyNoCash({cash: item.cash}))
      }});
      await w.open();
      await w.pickFolder('架空 太郎');
      assert.equal(w.ui.el['registration-cash'].hidden, false, item.name);
      assert.equal(checkboxIn(w.ui.el['registration-cash']), null, item.name);
      item.texts.forEach((text) => {
        assert.ok(w.ui.el['registration-cash'].textContent.indexOf(text) >= 0,
          item.name + ': ' + w.ui.el['registration-cash'].textContent);
      });
      (item.absent || []).forEach((text) => {
        assert.equal(w.ui.el['registration-cash'].textContent.indexOf(text), -1, item.name);
      });
      w.ids['registration-submit'].fire('click');
      await tick();
      assert.equal(w.ids['confirm-intro'].textContent.indexOf('続けて現金レシート'), -1,
        item.name);
      w.ids['confirm-submit'].fire('click');
      await tick();
      await tick();
      await tick();
      assert.equal(w.callsOf('webAppRegisterCustomer').length, 1, item.name);
      assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 0, item.name);
      assert.equal(w.ids['registration-next-cash'].hidden, false, item.name);
    }
  });

  // cashonlyui 22
  asyncTest('cashonlyui 22: 現金の候補を選ぶと cash を渡して調べ直し、登録中は押せない', async () => {
    const cashChoice = {status: 'NEED_CHOICE', choices: [{id: 'cash-a', name: '現金A'},
      {id: 'cash-b', name: '現金B'}]};
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashChoice}))
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    const choice = w.button('registration-cash', '現金B');
    assert.ok(choice);
    choice.fire('click');
    await tick();
    await tick();
    const calls = w.callsOf('webAppRegistrationInspect');
    assert.equal(calls.length, 2);
    assert.deepEqual(plain(calls[1].args[1]), {cash: 'cash-b'});

    const locked = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashChoice})),
      webAppRegisterCustomer: () => ({defer: true})
    }});
    await locked.open();
    await locked.pickFolder('架空 太郎');
    locked.ids['registration-submit'].fire('click');
    await tick();
    locked.ids['confirm-submit'].fire('click');
    await tick();
    const buttons = locked.buttons('registration-cash');
    assert.equal(buttons.length, 2);
    assert.deepEqual(buttons.map((button) => button.disabled), [true, true]);
  });

  // cashonlyui 23
  asyncTest('cashonlyui 23: クレカの呼出しが例外なら現金を呼ばず、失敗を出す', async () => {
    const w = world({responses: {
      webAppRegistrationInspect: plain(readyNoCash({cash: cashFound()})),
      webAppRegisterCustomer: () => { throw new Error('クレカのサーバーが落ちました'); }
    }});
    await w.open();
    await w.pickFolder('架空 太郎');
    await w.submit();
    assert.equal(w.callsOf('webAppRegisterCashReceipts').length, 0);
    assert.ok(w.ids.notice.className.indexOf('error') >= 0, w.ids.notice.className);
    assert.ok(w.notice().indexOf('クレカのサーバーが落ちました') >= 0, w.notice());
  });
};

if (require.main === module) {
  const tests = [];
  module.exports({assert: require('node:assert/strict'), test: (name, fn) => tests.push(fn)});
  Promise.resolve().then(() => tests[0]()).then(() => console.log('CASE_DONE'))
    .catch((error) => { console.error(error.stack); process.exitCode = 1; });
}
