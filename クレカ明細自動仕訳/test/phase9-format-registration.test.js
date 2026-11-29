'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');

module.exports = ({test, assert, gas}) => {
  function browserAsyncTest(name, fn) {
    if (process.argv[2] === '--browser-case') {
      if (process.argv[3] === name) test(name, fn);
    } else {
      test(name, () => {
        const output = execFileSync(process.execPath,
          [__filename, '--browser-case', name], {encoding: 'utf8', timeout: 30000});
        assert.match(output, /^CASE_DONE$/m);
      });
    }
  }
  const fixtureRoot = path.join(__dirname, 'fixtures');
  const revive = (value) => value && typeof value === 'object' && value.__date__
    ? new Date(value.__date__) : value;
  function fixture(group, slug) {
    const raw = JSON.parse(fs.readFileSync(path.join(fixtureRoot, group, slug + '.json'), 'utf8'));
    raw.sheets = raw.sheets.map((sheet) => ({
      name: sheet.name,
      rows: sheet.rows.map((row) => row.map(revive))
    }));
    return raw;
  }
  function setup() {
    gas.stubs.reset();
    gas.evaluate("SETTINGS.PARALLEL_WORK_FOLDER_ID = 'fmt-work-fake';");
    gas.stubs.createSpreadsheet('master', {sheets: [{name: '仮', values: [['x']]}]});
    gas.stubs.setActiveSpreadsheet('master');
    gas.call('setMasterSpreadsheetId', ['master']);
    gas.call('provisionMasterSheets');
    gas.call('installSmbcCsvFormat');
    gas.call('installSmbcXlsxFormat');
    gas.call('installAnnotatedFormatsBatch1');
  }
  function defs() {
    return gas.call('loadFormatDefinitions', [{status: 'active', enabled: true}]);
  }
  function detect(item) {
    const detections = item.sheets.map((sheet) => ({
      sheetName: sheet.name,
      candidates: gas.call('detectFormatWith', [defs(), sheet, item.fileType, item.fileName])
    }));
    return gas.call('aggregateSheetDetections', [detections,
      {origin: 'DISCOVERY', fileName: item.fileName, fileType: item.fileType,
        targetSheetName: null, sourceId: 'f1'}]);
  }
  function unknown(slug) { return fixture('unknown-formats', slug); }
  function clientEval(expression) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    const match = /<script>([\s\S]*?)<\/script>/.exec(source);
    assert.ok(match);
    const needle = "    el['customer-search'].addEventListener";
    const probe = `    globalThis.__probe = (${expression});\n    return;\n`;
    const sandbox = {document: {getElementById() { return {}; }}};
    vm.runInNewContext(match[1].replace(needle, probe + needle), sandbox);
    return JSON.parse(JSON.stringify(sandbox.__probe));
  }
  function browserWorld(responses = {}) {
    class Node {
      constructor(tag = 'div') {
        this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null;
        this.listeners = {}; this._text = ''; this.value = ''; this.checked = false;
        this.disabled = false; this.hidden = false; this.className = '';
        this.dataset = {}; this.attributes = {};
      }
      set textContent(value) {
        this.children.forEach((child) => { child.parentNode = null; });
        this.children = []; this._text = '';
        if (this.tagName === '#TEXT') this._text = String(value);
        else if (String(value)) {
          const child = new Node('#text'); child._text = String(value);
          child.parentNode = this; this.children.push(child);
        }
      }
      get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
      removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) { this.children.splice(index, 1); child.parentNode = null; }
        return child;
      }
      get firstChild() { return this.children[0] || null; }
      get lastChild() { return this.children[this.children.length - 1] || null; }
      addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); }
      fire(name) {
        if (this.disabled) return [];
        return (this.listeners[name] || []).map((listener) => listener({target: this, preventDefault() {}}));
      }
      focus() {
        if (this.disabled || document.activeElement === this) return;
        if (document.activeElement) document.activeElement.blur();
        document.activeElement = this;
        this._focusedValue = this.value;
        this._focusedChecked = this.checked;
      }
      blur() {
        if (document.activeElement !== this) return;
        document.activeElement = null;
        if (this.value !== this._focusedValue || this.checked !== this._focusedChecked)
          this.fire('change');
      }
      setAttribute(name, value) { this.attributes[name] = String(value); }
      getAttribute(name) { return this.attributes[name] || null; }
      scrollIntoView() { this.scrolled = true; }
      showModal() { this.open = true; }
      close() { this.open = false; }
      querySelector(selector) { return find(this, selector)[0] || null; }
      querySelectorAll(selector) { return find(this, selector); }
      closest(tag) {
        let node = this;
        while (node && node.tagName.toLowerCase() !== tag.toLowerCase()) node = node.parentNode;
        return node;
      }
    }
    function find(root, selector) {
      const parts = selector.split(',').map((part) => part.trim());
      const matches = (node, part) => {
        if (part[0] === '.') {
          const [name, pseudo] = part.slice(1).split(':');
          return node.className.split(/\s+/).includes(name) && (!pseudo || pseudo !== 'checked' || node.checked);
        }
        if (part[0] === '#') return node.id === part.slice(1);
        if (part[0] === '[') return Object.hasOwn(node.attributes, part.slice(1, -1));
        return node.tagName.toLowerCase() === part.toLowerCase();
      };
      const result = [];
      function visit(node) {
        node.children.forEach((child) => {
          if (parts.some((part) => matches(child, part))) result.push(child);
          visit(child);
        });
      }
      visit(root); return result;
    }
    const root = new Node('body');
    const ids = {};
    const document = {
      activeElement: null,
      createElement(tag) { return new Node(tag); },
      getElementById(id) {
        if (!ids[id]) { ids[id] = new Node(); ids[id].id = id; root.appendChild(ids[id]); }
        return ids[id];
      },
      querySelector(selector) { return root.querySelector(selector); },
      querySelectorAll(selector) { return root.querySelectorAll(selector); }
    };
    const calls = [];
    const pending = [];
    const runner = {
      withSuccessHandler(success) { this.success = success; return this; },
      withFailureHandler(failure) { this.failure = failure; return this; }
    };
    for (const name of ['webAppBootstrap', 'webAppListFolder', 'webAppListDestinations', 'webAppListReviews',
      'webAppFinalReview', 'webAppExplainUnknownFile', 'webAppPreviewFormat',
      'webAppSaveFormat', 'webAppRequeueFormatFiles', 'webAppReturnFileToCustomer',
      'webAppWithdrawFormat', 'webAppRunImport', 'webAppResolveReviews',
      'webAppRecheckCustomerFixFile', 'webAppResolveOtherReview', 'webAppResolveOtherReviewsBatch',
      'webAppPartnerNames', 'webAppRecoverStuckFile']) {
      runner[name] = (...args) => {
        calls.push({name, args});
        const success = runner.success, failure = runner.failure;
        try {
          const reply = typeof responses[name] === 'function' ? responses[name](...args) : responses[name];
          if (reply && reply.defer === true) {
            pending.push({name, args, reply(value) { success(value); },
              reject(error) { failure(error); }});
          } else if (reply instanceof Error) failure(reply);
          else success(reply);
        } catch (error) { failure(error); }
      };
    }
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    const script = /<script>([\s\S]*?)<\/script>/.exec(source)[1].replace(
      '    bootstrap();',
      '    globalThis.__ui = {state, el, window, startImport, loadFiles, updateActionButtons, invalidateOperations, renderDestinations: typeof renderDestinations === "function" ? renderDestinations : null, loadDestinations: typeof loadDestinations === "function" ? loadDestinations : null, chooseDestination: typeof chooseDestination === "function" ? chooseDestination : null, renderSelection, renderFiles, renderFormatPanel, previewFormat, saveFormat, returnFormatToCustomer, openFormat, chooseFolder, chooseCustomer, loadFinalReview, formatSetBusy, loadReviews, recheckCustomerFix: typeof recheckCustomerFix === "function" ? recheckCustomerFix : null, recoverStuckFile: typeof recoverStuckFile === "function" ? recoverStuckFile : null, failedFileReasonLines: typeof failedFileReasonLines === "function" ? failedFileReasonLines : null};');
    const sandbox = {document, google: {script: {run: runner}}, window: {open() { return {}; }},
      setTimeout, clearTimeout, setInterval() { return 1; }, clearInterval() {}, console};
    vm.runInNewContext(script, sandbox);
    return {ui: sandbox.__ui, document, calls, pending, ids, root, Node};
  }
  function recheckBrowserWorld(responses = {}) {
    const world = browserWorld(Object.assign({webAppListFolder: {kind: 'FILES', files: []}}, responses));
    const {state} = world.ui;
    state.customers = [{customerId: 'C001', customerName: '顧客一', canImport: true}];
    state.selectedCustomerId = 'C001'; state.selectedFolderId = 'card';
    state.files = [{fileId: 'target', fileName: '【要修正】<img src=x>.csv',
      state: 'CUSTOMER_FIX_REQUIRED', stateLabel: '要修正', importable: false,
      fixReason: {source: 'IMPORT', reasons: [{kind: 'PURPOSE_EMPTY', count: 1, rows: [2]}]}}];
    world.ui.renderSelection();
    return world;
  }
  function sfBrowserWorld(responses = {}) {
    const world = recheckBrowserWorld(responses);
    world.ui.state.files = [{fileId: 'sf_target', fileName: '<img src=x>.csv',
      state: 'FAILED', stateLabel: '失敗 (FAILED)', recoverable: true,
      failReason: {source: 'ERROR', code: 'DESTINATION_MISMATCH', label: '転記先の食い違い'}}];
    world.ui.renderFiles(); return world;
  }
  function sfButtons(world) {
    return world.ids['file-list'].querySelectorAll('button')
      .filter((node) => node.textContent === '取込待ちに戻す');
  }
  const sfFlush = () => new Promise((resolve) => setImmediate(resolve));

  test('sf 15: recovery buttons reasons and busy flags appear only on eligible non-format rows', () => {
    const world = sfBrowserWorld(), state = world.ui.state, failed = state.files[0];
    state.files.push({...failed, fileId: 'stuck', state: 'WRITING', stuck: true, stuckAfterMinutes: 10},
      ...['WRITING', 'FAILED', 'DISCOVERED', 'COMPLETED', 'CUSTOMER_FIX_REQUIRED', null].map((value, index) =>
        ({fileId: 'other' + index, fileName: 'file.csv', state: value, recoverable: false})),
      {...failed, fileId: 'format', state: 'REVIEW_WAIT', formatReviewId: 'format-review'});
    world.ui.renderFiles(); const buttons = sfButtons(world);
    assert.equal(buttons.length, 2);
    buttons.forEach((button) => {
      assert.equal(button.type, 'button'); assert.equal(button.className, 'button');
      assert.equal(button.disabled, false);
      const cell = button.parentNode;
      assert.equal(cell.parentNode.children[3], cell);
      assert.equal(cell.children.at(-2).tagName, 'BR');
      assert.equal(cell.children.at(-3).className, 'fix-reason');
    });
    assert.equal(buttons[0].parentNode.querySelector('.fix-reason').textContent,
      '理由：転記先の食い違い（DESTINATION_MISMATCH）');
    assert.equal(buttons[1].parentNode.querySelector('.fix-reason').textContent,
      '10 分以上動きがありません。実行の時間の上限（6 分）で止まった可能性があります。');
    state.files[1].stuckAfterMinutes = 7;
    world.ui.renderFiles();
    assert.equal(sfButtons(world)[1].parentNode.querySelector('.fix-reason').textContent,
      '7 分以上動きがありません。実行の時間の上限（6 分）で止まった可能性があります。');
    assert.equal(world.ids['file-list'].querySelectorAll('button').length, 4, 'two recovery, one recheck, one format');
    for (const busy of ['importBusy', 'resolveBusy', 'formatBusy']) {
      state[busy] = true; world.ui.renderFiles();
      sfButtons(world).forEach((button) => { assert.equal(button.disabled, true); button.fire('click'); });
      assert.equal(world.calls.length, 0); state[busy] = false;
    }
    for (const [reason, expected] of [
      [{source: 'ERROR', code: 'UNKNOWN', label: null}, '理由：UNKNOWN'],
      [{source: 'NONE'}, '理由の記録はありません'],
      [{source: 'UNAVAILABLE'}, '理由を読み込めませんでした'],
      [{source: 'other'}, '理由の記録はありません'], [null, '理由の記録はありません']]) {
      state.files = [{...failed, failReason: reason}]; world.ui.renderFiles();
      assert.equal(sfButtons(world)[0].parentNode.querySelector('.fix-reason').textContent, expected);
      assert.deepEqual(Array.from(world.ui.failedFileReasonLines(reason)), [expected]);
    }
  });

  browserAsyncTest('sf 16: confirmation cancellation busy lifetime success notice and one file refresh', async () => {
    const cancelled = sfBrowserWorld();
    assert.equal(sfButtons(cancelled).length, 1);
    const pendingCancel = sfButtons(cancelled)[0].fire('click')[0];
    assert.equal(cancelled.ids['confirm-title'].textContent, '取込待ちに戻す');
    assert.equal(cancelled.ids['confirm-intro'].textContent,
      '「<img src=x>.csv」を取込待ちに戻します。途中まで転記した行があれば、先に仕上げてから戻します（同じ取引を二重に書きません）。取り込み直すのは［記帳を実行］を押したときです。同じ理由でまた止まるときは管理者へ連絡してください。');
    assert.equal(cancelled.calls.length, 0);
    cancelled.ids['confirm-cancel'].fire('click'); await pendingCancel;
    assert.equal(cancelled.calls.length, 0); assert.equal(cancelled.ui.state.formatBusy, false);
    for (const busy of ['importBusy', 'resolveBusy', 'formatBusy']) {
      cancelled.ui.state[busy] = true;
      await cancelled.ui.recoverStuckFile(cancelled.ui.state.files[0]);
      assert.equal(cancelled.calls.length, 0); assert.equal(cancelled.ui.state.formatConfirmResolve, null);
      cancelled.ui.state[busy] = false;
    }
    for (const [recovered, waitMinutes] of [[0, 0], [2, 7]]) {
      let notice;
      const world = sfBrowserWorld({webAppRecoverStuckFile: {defer: true}, webAppListFolder() {
        assert.equal(world.ui.state.formatBusy, false); notice = world.ids.notice.textContent;
        return {kind: 'FILES', files: []};
      }});
      const pending = sfButtons(world)[0].fire('click')[0];
      assert.equal(world.calls.length, 0);
      world.ids['confirm-submit'].fire('click'); await sfFlush();
      assert.equal(world.ui.state.formatBusy, true); assert.equal(sfButtons(world)[0].disabled, true);
      assert.deepEqual(JSON.parse(JSON.stringify(world.calls)),
        [{name: 'webAppRecoverStuckFile', args: ['C001', 'card', 'sf_target']}]);
      world.pending.shift().reply({ok: true, fileName: '<img src=x>.csv', recovered, waitMinutes});
      await pending;
      const expected = '「<img src=x>.csv」を取込待ちに戻しました。［記帳を実行］で取り込みます。' +
        (recovered ? '途中まで転記していた 2 件を仕上げました。' : '') +
        (waitMinutes ? 'Drive で最近更新されたため、取り込めるのはあと 7 分たってからです。' : '');
      assert.equal(world.ids.notice.textContent, expected); assert.equal(notice, expected);
      assert.equal(world.ids.notice.className, 'notice visible success');
      assert.equal(world.ui.state.formatBusy, false);
      assert.deepEqual(world.calls.map((call) => call.name), ['webAppRecoverStuckFile', 'webAppListFolder', 'webAppListDestinations']);
      assert.deepEqual(Array.from(world.calls[1].args), ['C001', 'card']);
      assert.deepEqual(Array.from(world.calls[2].args), ['C001', 'card']);
      assert.equal(world.root.querySelectorAll('img').length, 0);
    }
  });

  browserAsyncTest('sf 17: changed running coded unknown and exception responses refresh once and release busy', async () => {
    const cases = [
      [{ok: false, code: 'STATE_CHANGED', fileName: '現在.csv', stateLabel: '完了 (COMPLETED)'},
        'warning', '「現在.csv」は状態が変わっています（現在: 完了 (COMPLETED)）。一覧を読み直しました。'],
      [{ok: false, code: 'STILL_RUNNING', fileName: '現在.csv', waitMinutes: 7},
        'warning', '「現在.csv」はまだ取込中の可能性があります。あと 7 分たってから、一覧を読み直してもう一度お試しください。'],
      [{ok: false, code: 'DESTINATION_MISMATCH', label: '<img src=x>', fileName: '現在.csv'},
        'error', '「現在.csv」を戻せませんでした（<img src=x>）。管理者へ連絡してください。'],
      [{ok: false, code: 'UNKNOWN', label: null, fileName: '現在.csv'},
        'error', '「現在.csv」を戻せませんでした（UNKNOWN）。管理者へ連絡してください。'],
      [new Error('<img src=x> サーバーで停止'), 'error', '<img src=x> サーバーで停止'],
      ...[null, {}, {ok: 'true'}].map((reply) => [reply, 'error', '処理に失敗しました。管理者へ連絡してください。'])
    ];
    for (const [reply, kind, text] of cases) {
      const world = sfBrowserWorld({webAppRecoverStuckFile: {defer: true}});
      assert.equal(sfButtons(world).length, 1);
      const pending = sfButtons(world)[0].fire('click')[0];
      world.ids['confirm-submit'].fire('click'); await sfFlush();
      assert.equal(world.ui.state.formatBusy, true);
      const request = world.pending.shift();
      if (reply instanceof Error) request.reject(reply); else request.reply(reply);
      await pending;
      assert.equal(world.ui.state.formatBusy, false);
      assert.equal(world.ids.notice.textContent, text); assert.equal(world.ids.notice.className, 'notice visible ' + kind);
      assert.deepEqual(world.calls.map((call) => call.name), ['webAppRecoverStuckFile', 'webAppListFolder', 'webAppListDestinations']);
      assert.deepEqual(Array.from(world.calls[2].args), ['C001', 'card']);
      assert.equal(world.root.querySelectorAll('img').length, 0);
    }
  });

  test('sf 18: recovery paths render hostile strings as text and contain no HTML-writing sinks', () => {
    const world = sfBrowserWorld(), hostile = '<img src=x onerror=alert(1)>';
    assert.equal(typeof world.ui.recoverStuckFile, 'function');
    assert.equal(typeof world.ui.failedFileReasonLines, 'function');
    const reason = {source: 'ERROR', code: hostile, label: hostile};
    world.ui.state.files[0].fileName = hostile; world.ui.state.files[0].failReason = reason;
    world.ui.renderFiles();
    assert.equal(world.ids['file-list'].querySelector('.fix-reason').textContent,
      '理由：' + hostile + '（' + hostile + '）');
    assert.deepEqual(Array.from(world.ui.failedFileReasonLines(reason)), ['理由：' + hostile + '（' + hostile + '）']);
    assert.equal(world.root.querySelectorAll('img').length, 0);
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    for (const name of ['renderFiles', 'recoverStuckFile', 'failedFileReasonLines']) {
      const start = source.indexOf('function ' + name + '(');
      assert.ok(start >= 0, name);
      const end = source.indexOf('\n    }', start), body = source.slice(start, end);
      for (const sink of ['inner' + 'HTML', 'outer' + 'HTML', 'insertAdjacent' + 'HTML', 'document.write'])
        assert.equal(body.includes(sink), false, name + ': ' + sink);
    }
  });

  function recheckButtons(world) {
    return world.ids['file-list'].querySelectorAll('button')
      .filter((node) => node.textContent === '修正済み → 取込待ちに戻す');
  }

  test('rc 9: only customer-fix rows without format reviews expose one safe recheck button', () => {
    const world = recheckBrowserWorld();
    const {state} = world.ui;
    const fix = state.files[0];
    state.files.push(...['DISCOVERED', 'COMPLETED', null, 'REVIEW_WAIT'].map((value, index) =>
      ({fileId: 'other' + index, fileName: 'other.csv', state: value, stateLabel: value || '取込可能',
        formatReviewId: value === 'REVIEW_WAIT' ? 'format-review' : null})),
    {...fix, fileId: 'format-fix', formatReviewId: 'another-format-review'});
    world.ui.renderFiles();
    const buttons = recheckButtons(world);
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].type, 'button');
    assert.equal(buttons[0].className, 'button');
    assert.equal(buttons[0].disabled, false);
    const cell = buttons[0].parentNode, row = cell.parentNode;
    assert.equal(row.children[3], cell);
    assert.equal(cell.children.at(-2).tagName, 'BR');
    assert.equal(cell.children.at(-3).className, 'fix-reason');
    assert.equal(row.children[0].textContent, fix.fileName);
    assert.equal(world.ids['file-list'].querySelectorAll('img').length, 0);
    for (const busy of ['importBusy', 'resolveBusy', 'formatBusy']) {
      state[busy] = true; world.ui.renderFiles();
      assert.equal(recheckButtons(world)[0].disabled, true, busy);
      recheckButtons(world)[0].fire('click');
      assert.equal(world.calls.length, 0);
      state[busy] = false;
    }
  });

  browserAsyncTest('rc 10: confirmation cancellation is inert and successful recheck refreshes once after its notice', async () => {
    const cancelled = recheckBrowserWorld();
    const cancelPending = recheckButtons(cancelled)[0].fire('click')[0];
    assert.equal(cancelled.ids['confirm-title'].textContent, '取込待ちに戻す');
    assert.equal(cancelled.ids['confirm-intro'].textContent,
      '「【要修正】<img src=x>.csv」を取込待ちに戻します。顧客が元ファイルを直し終えたときだけ戻してください。' +
      '［記帳を実行］で取り込み直し、まだ直っていなければ、もう一度【要修正】になります。戻すだけでは転記先に何も書きません。');
    assert.equal(cancelled.calls.length, 0);
    cancelled.ids['confirm-cancel'].fire('click'); await cancelPending;
    assert.equal(cancelled.calls.length, 0);
    assert.equal(cancelled.ui.state.formatBusy, false);
    cancelled.ui.state.importBusy = true;
    await cancelled.ui.recheckCustomerFix(cancelled.ui.state.files[0]);
    assert.equal(cancelled.ui.state.formatConfirmResolve, null);
    assert.equal(cancelled.calls.length, 0);
    for (const waitMinutes of [0, 7]) {
      let noticeAtRefresh;
      const world = recheckBrowserWorld({webAppRecheckCustomerFixFile: {defer: true},
        webAppListFolder: () => {
          noticeAtRefresh = world.ids.notice.textContent;
          assert.equal(world.ui.state.formatBusy, false);
          return {kind: 'FILES', files: []};
        }});
      const pending = recheckButtons(world)[0].fire('click')[0];
      assert.equal(world.calls.length, 0);
      world.ids['confirm-submit'].fire('click');
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(world.ui.state.formatBusy, true);
      assert.equal(recheckButtons(world)[0].disabled, true);
      assert.deepEqual(JSON.parse(JSON.stringify(world.calls)),
        [{name: 'webAppRecheckCustomerFixFile', args: ['C001', 'card', 'target']}]);
      world.pending.shift().reply({ok: true, fileName: '【要修正】<img src=x>.csv', waitMinutes});
      await pending;
      const expected = '「【要修正】<img src=x>.csv」を取込待ちに戻しました。［記帳を実行］で取り込みます。' +
        'ファイル名の【要修正】は取り込むと外れます。' + (waitMinutes > 0 ?
          'Drive で最近更新されたため、取り込めるのはあと 7 分たってからです。' : '');
      assert.equal(world.ids.notice.textContent, expected);
      assert.equal(noticeAtRefresh, expected);
      assert.equal(world.ids.notice.className, 'notice visible success');
      assert.equal(world.ids.notice.querySelectorAll('img').length, 0);
      assert.equal(world.ui.state.formatBusy, false);
      assert.deepEqual(world.calls.map((item) => item.name),
        ['webAppRecheckCustomerFixFile', 'webAppListFolder', 'webAppListDestinations']);
      assert.deepEqual(Array.from(world.calls[1].args), ['C001', 'card']);
      assert.deepEqual(Array.from(world.calls[2].args), ['C001', 'card']);
    }
  });

  browserAsyncTest('rc 11: changed state exceptions and unknown replies show failure notices and release busy before refresh', async () => {
    const cases = [
      {reply: {ok: false, code: 'STATE_CHANGED', fileName: '現在.csv',
        stateLabel: '完了 (COMPLETED)'}, kind: 'warning',
      text: '「現在.csv」は状態が変わっています（現在: 完了 (COMPLETED)）。一覧を読み直しました。'},
      {reply: new Error('サーバーで停止しました'), kind: 'error', text: 'サーバーで停止しました'},
      ...[null, {}, {ok: 'true'}].map((reply) => ({reply, kind: 'error',
        text: '処理に失敗しました。管理者へ連絡してください。'}))
    ];
    for (const item of cases) {
      const world = recheckBrowserWorld({webAppRecheckCustomerFixFile: {defer: true}});
      const pending = recheckButtons(world)[0].fire('click')[0];
      world.ids['confirm-submit'].fire('click');
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(world.ui.state.formatBusy, true);
      const request = world.pending.shift();
      if (item.reply instanceof Error) request.reject(item.reply); else request.reply(item.reply);
      await pending;
      assert.equal(world.ui.state.formatBusy, false);
      assert.equal(world.ids.notice.textContent, item.text);
      assert.equal(world.ids.notice.className, 'notice visible ' + item.kind);
      assert.deepEqual(world.calls.map((call) => call.name),
        ['webAppRecheckCustomerFixFile', 'webAppListFolder', 'webAppListDestinations']);
      assert.deepEqual(Array.from(world.calls[2].args), ['C001', 'card']);
    }
  });

  function formatBrowserDiagnosis() {
    const columns = Object.fromEntries(['date', 'merchant', 'amount', 'purpose', 'amountFallback']
      .map((role, index) => [role, {column: ['A', 'B', 'C', 'D', null][index], source: 'HEADER'}]));
    return {ok: true, verdict: 'NEW', fileId: 'target', fileName: 'PAYPAY detail202502',
      sheetName: '明細', width: 5, warnings: [], customerSide: false,
      grid: {columnLetters: ['A', 'B', 'C', 'D', 'E'], rowNumbers: [1, 2, 3],
        cells: [['日付', '店名', '金額', '使用用途', '予備'],
          ['2025/2/1', '店A', '100', '食費', '200'], ['2025/2/2', '店B', '300', '雑費', '400']]},
      proposal: {baseFormatId: null, formatId: 'paypay_new', formatName: 'PayPay 新',
        sheetName: '明細', headerRow: 1, dataStartRow: 2, columns,
        amountCandidates: [{column: 'C', header: '金額'}, {column: 'E', header: '予備'}]}};
  }
  function mountedFormatWorld(responses = {}) {
    const world = browserWorld(responses);
    const {state, renderFormatPanel} = world.ui;
    state.selectedCustomerId = 'C001'; state.selectedFolderId = 'card';
    state.formatFileId = 'target'; state.formatDiagnosis = formatBrowserDiagnosis();
    const p = state.formatDiagnosis.proposal;
    state.formatAnswers = {baseFormatId: p.baseFormatId, formatId: p.formatId,
      formatName: p.formatName, sheetName: p.sheetName, headerRow: p.headerRow,
      dataStartRow: p.dataStartRow,
      columns: Object.fromEntries(Object.entries(p.columns).map(([k, v]) => [k, v.column])),
      acknowledgements: {customerSide: true, amountChoice: true}};
    state.formatPreview = {previewHash: 'hash', blocking: [],
      extraction: {count: 2, total: 400, category: {category: 2}, rows: [], excluded: [],
        billing: {}, year: {yearless: 0, inferred: 0, reviewRows: 0}}, amountComparison: []};
    state.formatHash = 'hash';
    renderFormatPanel();
    return world;
  }
  function control(world, tag, label) {
    return world.ids['format-body'].querySelectorAll(tag).find((node) =>
      node.textContent.includes(label));
  }
  function change(world, label, tag, value) {
    const field = control(world, 'label', label).querySelector(tag);
    assert.ok(field, label);
    if (tag === 'input' && field.type === 'checkbox') field.checked = value;
    else field.value = value;
    field.fire('change');
    return field;
  }
  function gridControl(world, label) {
    const select = world.ids['format-body'].querySelectorAll('select')
      .find((node) => node.getAttribute('aria-label') === label);
    assert.ok(select, label);
    return select;
  }
  function gridChange(world, label, value) {
    const select = gridControl(world, label);
    select.value = value; select.fire('change');
    return select;
  }
  test('compact 1: only grid choices remain below the identity fields with acknowledgements and actions', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    state.formatDiagnosis.customerSide = true;
    state.formatDiagnosis.nearest = [{formatId: 'example_base', formatName: '架空の土台'}];
    state.formatDiagnosis.purposeGap = {kind: 'PURPOSE_COLUMN_ABSENT'};
    state.formatRegistrationOpen = true;
    for (const verdict of ['NEW', 'NEAR']) {
      state.formatDiagnosis.verdict = verdict;
      renderFormatPanel();
      const body = world.ids['format-body'];
      assert.ok(!body.textContent.includes('列と形式の指定'));
      assert.ok(!body.querySelectorAll('h3').some((node) => node.textContent === '金額の列'));
      const selects = body.querySelectorAll('select');
      const gridSelects = selects.filter((select) => select.closest('table'));
      assert.equal(gridSelects.length, 8);
      assert.equal(selects.length - gridSelects.length, verdict === 'NEAR' ? 1 : 0);
      assert.ok(!body.querySelectorAll('input').some((input) => ['number', 'radio'].includes(input.type)));
      for (const label of ['入力ミスを様式として登録することを理解した', '金額の列を確認した']) {
        const check = control(world, 'label', label).querySelector('input');
        assert.equal(check.type, 'checkbox');
        assert.ok(body.children.indexOf(state.formatAcknowledgementHost) >
          body.children.indexOf(state.formatGridTable.parentNode));
      }
      assert.ok(control(world, 'button', '試し読み'));
      assert.ok(control(world, 'button', '保存して有効にする'));
    }
  });
  test('compact 2: identity values appear directly before the sample and after the nearest selector', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    state.formatAnswers.formatId = 'example_compact';
    state.formatAnswers.formatName = '架空の形式';
    for (const verdict of ['NEW', 'NEAR']) {
      state.formatDiagnosis.verdict = verdict;
      state.formatDiagnosis.nearest = [{formatId: 'example_base', formatName: '架空の土台', gapText: '列の違い'}];
      renderFormatPanel();
      const body = world.ids['format-body'];
      const id = control(world, 'label', '形式 ID').querySelector('input');
      const name = control(world, 'label', '形式名').querySelector('input');
      assert.equal(id.value, state.formatAnswers.formatId);
      assert.equal(name.value, state.formatAnswers.formatName);
      const fields = id.parentNode.parentNode;
      assert.ok(name.parentNode.parentNode === fields);
      assert.equal(fields.className, 'action-row');
      const sampleIndex = body.children.findIndex((node) => node.tagName === 'H3' && node.textContent === '見本の表');
      assert.ok(body.children[sampleIndex - 1] === fields);
      assert.ok(body.textContent.indexOf('形式 ID') < body.textContent.indexOf('見本の表'));
      if (verdict === 'NEAR') assert.equal(body.children[body.children.indexOf(fields) - 1].tagName, 'SELECT');
      else assert.match(body.children[body.children.indexOf(fields) - 1].textContent, /^近い形式がありません/);
    }
  });
  test('compact 3: identity edits invalidate preview in place and busy or saved fields reject changes', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    const body = world.ids['format-body'];
    const table = body.querySelector('table');
    const fields = ['形式 ID', '形式名'].map((label) => control(world, 'label', label).querySelector('input'));
    assert.equal(state.formatSaveButton.disabled, false);
    fields.forEach((field, index) => {
      field.focus(); field.value = index ? '架空の入力途中' : 'example_typing'; field.fire('input');
      assert.equal(state.formatAnswers[index ? 'formatName' : 'formatId'], field.value);
      assert.equal(state.formatPreview, null); assert.equal(state.formatHash, null);
      assert.equal(state.formatPreviewHost.textContent, ''); assert.equal(state.formatSaveButton.disabled, true);
      assert.equal(control(world, 'label', index ? '形式名' : '形式 ID').querySelector('input'), field);
      assert.equal(world.document.activeElement, field);
      assert.equal(body.querySelector('table'), table);
    });
    for (const mode of ['busy', 'saved']) {
      state.importBusy = mode === 'busy';
      state.formatSaved = mode === 'saved' ? {saved: true, formatId: 'example_saved', readback: 'OK',
        after: {count: 1, total: 100}, siblings: []} : null;
      renderFormatPanel();
      const before = JSON.stringify(state.formatAnswers);
      for (const label of ['形式 ID', '形式名']) {
        const field = control(world, 'label', label).querySelector('input');
        assert.equal(field.disabled, true, mode + ' ' + label);
        field.disabled = false; field.value = 'example_forged';
        field.fire('input'); field.fire('change');
        assert.equal(JSON.stringify(state.formatAnswers), before);
      }
    }
  });
  test('compact 4: customer registration hides identity and grid until opened and matched verdicts hide both', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    state.formatDiagnosis.customerSide = true;
    state.formatDiagnosis.nearest = [{formatId: 'example_base', formatName: '架空の土台'}];
    state.formatDiagnosis.purposeGap = {kind: 'PURPOSE_COLUMN_ABSENT'};
    state.formatRegistrationOpen = false;
    renderFormatPanel();
    for (const label of ['形式 ID', '形式名']) assert.equal(control(world, 'label', label), undefined);
    assert.equal(world.ids['format-body'].querySelector('table'), null);
    control(world, 'button', '別の形式として登録する…').fire('click');
    for (const label of ['形式 ID', '形式名']) assert.ok(control(world, 'label', label));
    assert.ok(world.ids['format-body'].querySelector('table'));
    for (const verdict of ['MATCHES_ACTIVE', 'AMBIGUOUS']) {
      state.formatDiagnosis.verdict = verdict;
      state.formatDiagnosis.matched = {formatId: 'example_active', formatName: '架空の登録済み形式'};
      renderFormatPanel();
      for (const label of ['形式 ID', '形式名']) assert.equal(control(world, 'label', label), undefined);
      assert.equal(world.ids['format-body'].querySelector('table'), null);
    }
  });
  test('compact 5: preview compares amount candidates in order with totals differences and the selected marker', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    const proposal = state.formatDiagnosis.proposal;
    proposal.columns.amount = {column: 'B', source: 'REFERENCE'};
    const preview = state.formatPreview;
    preview.amountComparison = [{column: 'E', total: 600, differsRows: 2}];
    renderFormatPanel();
    const host = state.formatPreviewHost;
    const heading = host.children.findIndex((node) => node.textContent === '金額の候補');
    assert.ok(heading >= 0);
    assert.match(host.children[heading - 1].textContent, /^2 件、合計/);
    assert.deepEqual(host.children.slice(heading + 1, heading + 4).map((node) => node.textContent),
      ['B「店名」 店A', 'C「金額」 100 合計 400 相違 0 行（選択中）', 'E「予備」 200 合計 600 相違 2 行']);
    assert.ok(!state.formatAcknowledgementHost.textContent.includes('金額の候補'));
    state.formatAnswers.columns.amount = 'E';
    renderFormatPanel();
    const lines = state.formatPreviewHost.querySelectorAll('p').map((node) => node.textContent);
    assert.ok(lines.includes('C「金額」 100'));
    assert.ok(lines.includes('E「予備」 200 合計 600 相違 2 行（選択中）'));
    proposal.amountCandidates[0].header = '<b>架空の見出し</b>';
    renderFormatPanel();
    const literal = state.formatPreviewHost.querySelectorAll('p').find((node) => node.textContent.startsWith('C「'));
    assert.equal(literal.textContent, 'C「<b>架空の見出し</b>」 100');
    assert.equal(literal.children.length, 1); assert.equal(literal.firstChild.tagName, '#TEXT');
    for (const candidates of [[{column: 'C', header: '金額'}], []]) {
      proposal.amountCandidates = candidates; renderFormatPanel();
      assert.ok(!state.formatPreviewHost.textContent.includes('金額の候補'));
    }
    proposal.amountCandidates = [{column: 'C', header: '金額'}, {column: 'E', header: '予備'}];
    for (const result of [null, {blocking: [], amountComparison: preview.amountComparison}]) {
      state.formatPreview = result; renderFormatPanel();
      assert.ok(!world.ids['format-body'].textContent.includes('金額の候補'));
    }
  });
  test('compact 6: grid changes synchronize existing nodes without removed controls or overwriting typed identity', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    const body = world.ids['format-body'];
    for (const field of ['formatColumnSelects', 'formatRowInputs', 'formatAmountLabels']) assert.equal(typeof state[field], 'undefined');
    const table = state.formatGridTable;
    const selects = body.querySelectorAll('select');
    const id = control(world, 'label', '形式 ID').querySelector('input');
    const name = control(world, 'label', '形式名').querySelector('input');
    id.value = 'example_unfinished'; name.value = '架空の未確定名';
    assert.doesNotThrow(() => gridChange(world, 'E 列の役割', 'date'));
    assert.equal(state.formatAnswers.columns.date, 'E');
    assert.equal(gridControl(world, 'A 列の役割').value, '');
    assert.doesNotThrow(() => gridChange(world, '3 行目の役', 'header'));
    assert.equal(state.formatAnswers.headerRow, 3); assert.equal(state.formatAnswers.dataStartRow, 4);
    assert.equal(table.children[1].className, ''); assert.equal(table.children[2].className, '');
    assert.equal(table.children[3].className, 'format-header');
    assert.doesNotThrow(() => gridChange(world, '1 行目の役', 'start'));
    assert.equal(table.children[1].className, 'format-start');
    assert.deepEqual([1, 2, 3].map((n) => gridControl(world, n + ' 行目の役').value), ['start', '', 'header']);
    assert.equal(body.querySelector('table'), table); assert.deepEqual(body.querySelectorAll('select'), selects);
    assert.equal(control(world, 'label', '形式 ID').querySelector('input'), id);
    assert.equal(control(world, 'label', '形式名').querySelector('input'), name);
    assert.equal(id.value, 'example_unfinished'); assert.equal(name.value, '架空の未確定名');
  });
  test('grid 1: column and row roles have fixed accessible choices and separate storage', () => {
    const world = mountedFormatWorld();
    const columns = ['A', 'B', 'C', 'D', 'E'].map((letter) => gridControl(world, letter + ' 列の役割'));
    const rows = [1, 2, 3].map((number) => gridControl(world, number + ' 行目の役'));
    assert.deepEqual(columns.map((select) => select.value), ['date', 'merchant', 'amount', 'purpose', '']);
    assert.deepEqual(rows.map((select) => select.value), ['header', 'start', '']);
    for (const select of columns) {
      assert.deepEqual(select.children.map((option) => [option.value, option.textContent]),
        [['', '—'], ['date', '利用日'], ['merchant', '店名'], ['amount', '金額'],
          ['purpose', '使用用途'], ['amountFallback', '予備金額']]);
      assert.equal(select.closest('label'), null);
      assert.equal(select.parentNode.tagName, 'TH');
    }
    columns.forEach((select, index) => assert.equal(select.parentNode.children
      .filter((node) => node !== select).map((node) => node.textContent).join(''), 'ABCDE'[index]));
    rows.forEach((select, index) => {
      assert.equal(select.closest('label'), null);
      assert.equal(select.parentNode.tagName, 'TD');
      assert.equal(select.parentNode.children.filter((node) => node !== select)
        .map((node) => node.textContent).join(''), String(index + 1));
      assert.deepEqual(select.children.map((option) => [option.value, option.textContent]),
        [['', '—'], ['header', '見出し行'], ['start', '明細の開始行']]);
    });
    assert.deepEqual(Array.from(world.ui.state.formatGridColumnSelects), columns);
    assert.deepEqual(Array.from(world.ui.state.formatGridRowSelects), rows);
    world.ui.state.formatAnswers.columns.merchant = 'A';
    world.ui.state.formatAnswers.dataStartRow = 1;
    world.ui.renderFormatPanel();
    assert.equal(gridControl(world, 'A 列の役割').value, 'date');
    assert.equal(gridControl(world, '1 行目の役').value, 'header');
  });
  test('grid 2: table column edits synchronize controls and invalidate preview in place', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    const table = world.ids['format-body'].querySelector('table');
    const date = gridControl(world, 'E 列の役割');
    const selects = world.ids['format-body'].querySelectorAll('select');
    gridChange(world, 'E 列の役割', 'date');
    assert.equal(state.formatAnswers.columns.date, 'E');
    assert.equal(date.value, 'date');
    assert.equal(state.formatManualColumns.date, true);
    assert.equal(gridControl(world, 'A 列の役割').value, '');
    assert.equal(state.formatPreview, null);
    assert.equal(state.formatHash, null);
    assert.equal(state.formatPreviewHost.textContent, '');
    assert.equal(state.formatSaveButton.disabled, true);
    assert.equal(world.ids['format-body'].querySelector('table'), table);
    assert.equal(gridControl(world, 'E 列の役割'), date);
    assert.deepEqual(world.ids['format-body'].querySelectorAll('select'), selects);
    assert.equal(gridControl(world, 'E 列の役割').parentNode, table.children[0].children[5]);
  });
  test('grid 3: table assignments and clearing remove every conflicting role', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    gridChange(world, 'A 列の役割', 'merchant');
    assert.equal(state.formatAnswers.columns.merchant, 'A');
    assert.equal(state.formatAnswers.columns.date, null);
    assert.equal(gridControl(world, 'B 列の役割').value, '');
    assert.equal(state.formatManualColumns.date, true);
    gridChange(world, 'A 列の役割', '');
    assert.equal(state.formatAnswers.columns.merchant, null);
    assert.equal(state.formatManualColumns.merchant, true);
    state.formatAnswers.columns.date = 'B';
    state.formatAnswers.columns.merchant = 'B';
    state.formatAnswers.columns.amountFallback = 'B';
    world.ui.renderFormatPanel();
    gridChange(world, 'B 列の役割', '');
    for (const role of ['date', 'merchant', 'amountFallback']) {
      assert.equal(state.formatAnswers.columns[role], null);
      assert.equal(state.formatManualColumns[role], true);
    }
  });
  test('grid 4: grid assignment clears conflicts and none clears only its own role', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    gridChange(world, 'B 列の役割', 'date');
    assert.equal(state.formatAnswers.columns.date, 'B');
    assert.equal(state.formatAnswers.columns.merchant, null);
    assert.equal(gridControl(world, 'B 列の役割').value, 'date');
    assert.equal(gridControl(world, 'A 列の役割').value, '');
    assert.equal(state.formatManualColumns.merchant, true);
    const before = JSON.parse(JSON.stringify(state.formatAnswers.columns));
    gridChange(world, 'B 列の役割', '');
    assert.deepEqual(JSON.parse(JSON.stringify(state.formatAnswers.columns)), {...before, date: null});
  });
  test('grid 5: row picks synchronize roles and highlights without replacing nodes', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    const table = world.ids['format-body'].querySelector('table');
    const rowPicks = [1, 2, 3].map((n) => gridControl(world, n + ' 行目の役'));
    gridChange(world, '3 行目の役', 'header');
    assert.equal(state.formatAnswers.headerRow, 3);
    assert.equal(state.formatAnswers.dataStartRow, 4);
    assert.equal(table.children[3].className, 'format-header');
    assert.equal(table.children[1].className, '');
    assert.deepEqual(rowPicks.map((select) => select.value), ['', '', 'header']);
    gridChange(world, '1 行目の役', 'start');
    assert.equal(state.formatAnswers.dataStartRow, 1);
    assert.equal(state.formatAnswers.headerRow, 3);
    assert.equal(table.children[1].className, 'format-start');
    gridChange(world, '1 行目の役', 'header');
    gridChange(world, '3 行目の役', 'start');
    gridChange(world, '2 行目の役', 'header');
    assert.equal(state.formatAnswers.headerRow, 2);
    assert.equal(state.formatAnswers.dataStartRow, 3);
    // 開始行がちょうど次の行だと、常に寄せる実装も通るので離れた行でも確かめる。
    gridChange(world, '3 行目の役', 'header');
    gridChange(world, '1 行目の役', 'header');
    gridChange(world, '2 行目の役', 'header');
    assert.equal(state.formatAnswers.headerRow, 2);
    assert.equal(state.formatAnswers.dataStartRow, 4);
    assert.equal(world.ids['format-body'].querySelector('table'), table);
    assert.deepEqual([1, 2, 3].map((n) => gridControl(world, n + ' 行目の役')), rowPicks);
  });
  test('grid 6: choosing no row role preserves answers and restores the current selection', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    const before = JSON.stringify(state.formatAnswers);
    const preview = state.formatPreview;
    assert.equal(gridChange(world, '1 行目の役', '').value, 'header');
    assert.equal(JSON.stringify(state.formatAnswers), before);
    assert.equal(gridChange(world, '3 行目の役', '').value, '');
    assert.equal(JSON.stringify(state.formatAnswers), before);
    assert.equal(gridChange(world, '2 行目の役', '').value, 'start');
    assert.equal(JSON.stringify(state.formatAnswers), before);
    // 答えが変わらないので、試し読みの結果は残り、保存もできるまま。
    assert.equal(state.formatPreview, preview);
    assert.equal(state.formatHash, 'hash');
  });
  test('grid 7: amount candidates constrain table choices including reference columns', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    const amountOption = (letter) => gridControl(world, letter + ' 列の役割').children
      .find((option) => option.value === 'amount');
    assert.deepEqual(['A', 'B', 'C', 'D', 'E'].map((letter) => amountOption(letter).disabled),
      [true, true, false, true, false]);
    gridChange(world, 'E 列の役割', 'amount');
    assert.equal(state.formatAnswers.columns.amount, 'E');
    assert.equal(gridControl(world, 'C 列の役割').value, '');
    gridChange(world, 'C 列の役割', 'amount');
    assert.equal(gridControl(world, 'C 列の役割').value, 'amount');
    assert.equal(gridControl(world, 'E 列の役割').value, '');
    for (const candidates of [[{column: 'C', header: '金額'}], []]) {
      state.formatDiagnosis.proposal.amountCandidates = candidates;
      renderFormatPanel();
      assert.ok(['A', 'B', 'C', 'D', 'E'].every((letter) => !amountOption(letter).disabled));
      gridChange(world, 'B 列の役割', 'amount');
      assert.equal(state.formatAnswers.columns.amount, 'B');
      assert.equal(gridControl(world, 'B 列の役割').value, 'amount');
      assert.equal(state.formatAnswers.columns.merchant, null);
    }
    state.formatDiagnosis.proposal.amountCandidates = [{column: 'C', header: '金額'}, {column: 'E', header: '予備'}];
    state.formatDiagnosis.proposal.columns.amount = {column: 'B', source: 'REFERENCE'};
    renderFormatPanel();
    assert.equal(amountOption('B').disabled, false);
    gridChange(world, 'C 列の役割', 'amount');
    gridChange(world, 'B 列の役割', 'amount');
    assert.equal(state.formatAnswers.columns.amount, 'B');
    assert.deepEqual(['B', 'C', 'E'].map((letter) => gridControl(world, letter + ' 列の役割').value),
      ['amount', '', '']);
  });
  test('grid 8: table purpose edits preserve the warning and acknowledgement conditions', () => {
    const world = mountedFormatWorld();
    const acknowledgements = JSON.stringify(world.ui.state.formatAnswers.acknowledgements);
    assert.equal(control(world, 'label', '入力ミスを様式として登録することを理解した'), undefined);
    gridChange(world, 'E 列の役割', 'purpose');
    assert.equal(world.ui.state.formatAnswers.columns.purpose, 'E');
    assert.ok(world.ui.state.formatAcknowledgementHost.textContent.includes('E列（見出し「予備」）'));
    assert.equal(control(world, 'label', '入力ミスを様式として登録することを理解した')
      .querySelector('input').type, 'checkbox');
    assert.equal(JSON.stringify(world.ui.state.formatAnswers.acknowledgements),
      acknowledgements);
  });
  test('grid 9: busy and saved table controls are disabled and forged changes cannot alter answers', () => {
    for (const mode of ['busy', 'saved']) {
      const world = mountedFormatWorld();
      const {state, renderFormatPanel} = world.ui;
      if (mode === 'busy') state.importBusy = true;
      else state.formatSaved = {saved: true, formatId: 'example_grid', readback: 'OK',
        after: {count: 1, total: 100}, siblings: []};
      renderFormatPanel();
      const selects = ['A', 'B', 'C', 'D', 'E'].map((letter) => gridControl(world, letter + ' 列の役割'))
        .concat([1, 2, 3].map((number) => gridControl(world, number + ' 行目の役')));
      assert.ok(selects.every((select) => select.disabled), mode);
      const before = JSON.stringify(state.formatAnswers);
      const hash = state.formatHash, preview = state.formatPreview;
      for (const select of selects) {
        select.disabled = false;
        select.value = select.getAttribute('aria-label').includes('列') ? 'merchant' : 'header';
        select.fire('change');
        assert.equal(JSON.stringify(state.formatAnswers), before, mode + ' ' + select.getAttribute('aria-label'));
        assert.equal(state.formatHash, hash); assert.equal(state.formatPreview, preview);
      }
    }
  });
  test('compact 7: the save button in the panel follows the acknowledgements', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    state.formatPreview.requiresAmountChoice = true;
    renderFormatPanel();
    assert.equal(state.formatSaveButton.disabled, false);
    state.formatAnswers.acknowledgements.amountChoice = false;
    renderFormatPanel();
    assert.equal(state.formatSaveButton.disabled, true);
  });
  test('grid 11: picking the current start row as header moves the start to the next row', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    gridChange(world, '2 行目の役', 'header');
    assert.equal(state.formatAnswers.headerRow, 2);
    assert.equal(state.formatAnswers.dataStartRow, 3);
    assert.equal(gridControl(world, '2 行目の役').value, 'header');
    assert.equal(gridControl(world, '3 行目の役').value, 'start');
  });
  test('grid 12: the amount grid choice takes its column from the role that held it', () => {
    const world = mountedFormatWorld();
    const {state} = world.ui;
    gridChange(world, 'E 列の役割', 'amountFallback');
    assert.equal(state.formatAnswers.columns.amountFallback, 'E');
    gridChange(world, 'E 列の役割', 'amount');
    assert.equal(state.formatAnswers.columns.amount, 'E');
    assert.equal(state.formatAnswers.columns.amountFallback, null);
    assert.equal(gridControl(world, 'E 列の役割').value, 'amount');
  });
  function webWorld() {
    setup();
    gas.stubs.setSpreadsheetOwner('master', 'owner@example.com');
    gas.stubs.setActiveUser('owner@example.com');
    gas.stubs.createSpreadsheet('dest', {sheets: [{name: '入力用シート',
      values: [['', '利用日', 'freee取引先名', '摘要', '金額', 'メモ', '内部ID',
        '税区分', '勘定科目', '消費税']],
      maxRows: 30, maxColumns: 10}]});
    const card = gas.stubs.createFolder('card', {name: 'カード', fileIds: [], subFolderIds: []});
    gas.stubs.createFolder('root', {name: '顧客ルート', fileIds: [], subFolderIds: ['card']});
    gas.call('registerTestCustomer', [{customerId: 'C001', customerName: '顧客一',
      sourceFolderId: 'root', destinationSpreadsheetId: 'dest',
      destinationSheetName: '入力用シート',
      columns: {B: 2, F: 3, I: 4, K: 5, M: 6, txId: 7},
      rowScanLastColumn: 10, rowScanExcludedColumns: [8, 9, 10],
      reviewers: 'owner@example.com', admins: 'owner@example.com'}]);
    return {card};
  }
  function putUnknown(card, slug, fileId, review = true) {
    const item = unknown(slug);
    gas.stubs.createFile(fileId, {name: item.fileName, bytes: Buffer.from('fixture-' + fileId),
      xlsxSheets: item.sheets.map((sheet) => ({name: sheet.name, values: sheet.rows})),
      lastUpdated: new Date(Date.now() - 3600000)});
    card.fileIds.push(fileId);
    if (review) gas.call('registerReview', [{reviewType: 'FORMAT_UNKNOWN', customerId: 'C001',
      customerName: '顧客一', fileId, fileNameOriginal: item.fileName}]);
    return item;
  }
  function replaceFixtureFile(slug, fileId, change) {
    const item = unknown(slug);
    change(item.sheets[0].rows);
    gas.stubs.createFile(fileId, {name: item.fileName, bytes: Buffer.from('modified-' + fileId),
      xlsxSheets: item.sheets.map((sheet) => ({name: sheet.name, values: sheet.rows})),
      lastUpdated: new Date(Date.now() - 3600000)});
  }
  function seedWaiting(fileId, fileName) {
    const customer = gas.call('getCustomerById', ['C001']);
    gas.call('createOrUpdateProcessLog', ['R1', customer,
      {fileId, name: fileName, state: 'REVIEW_WAIT', contentHash: 'submitted-old'}]);
  }
  function prepareImportRuntime() {
    const values = Array.from({length: 8}, () => Array(10).fill(''));
    const formulas = Array.from({length: 8}, () => Array(10).fill(''));
    values[0] = ['', '利用日', 'freee取引先名', '摘要', '金額', 'メモ',
      '内部ID', '税区分', '勘定科目', '消費税'];
    for (let row = 2; row <= 8; row += 1) {
      values[row - 1][7] = '課税10%'; values[row - 1][8] = '会議費';
      formulas[row - 1][9] = `=IF(E${row}="","",ROUND(E${row}/11,0))`;
    }
    gas.stubs.createSpreadsheet('dest', {name: '顧客一_雛形', sheets: [
      {name: '入力用シート', values, formulas, maxRows: 50, maxColumns: 10},
      {name: '取込用', values: [['出力']], formulas: [[''], ['=入力用シート!B1']],
        maxRows: 20, maxColumns: 10},
      {name: '取引先一覧', values: [['元店名', '取引先名']]}
    ]});
    gas.stubs.createFolder('destParent', {fileIds: ['dest'], subFolderIds: []});
    gas.stubs.createSpreadsheet('txidx', {sheets: []});
    gas.stubs.createSpreadsheet('snap', {sheets: []});
    gas.stubs.createFolder('corpus', {fileIds: []});
    gas.evaluate("SETTINGS.EXECUTION_TIMEOUT_SECONDS=300;" +
      "SETTINGS.SAFETY_MARGIN_SECONDS=60;" +
      "SETTINGS.TX_INDEX_SPREADSHEET_ID='txidx';" +
      "SETTINGS.SNAPSHOT_SPREADSHEET_ID='snap';" +
      "SETTINGS.SAMPLE_CORPUS_FOLDER_ID='corpus';" +
      "SETTINGS.PARALLEL_WORK_FOLDER_ID='fmt-work-fake';" +
      'SETTINGS.FAULT_INJECTION=null;');
  }

  test('fmt 1: Aeon short transactions stop before the installment section', () => {
    setup();
    gas.call('opsDisableAeonX8');
    for (const slug of ['イオンゴールドカード__meisai202508', 'イオンカード__meisai202503']) {
      const result = detect(unknown(slug));
      assert.equal(result.status, 'RESOLVED', slug);
      assert.equal(result.formatId, 'aeon_x9', slug);
    }
  });

  test('fmt 2: stopping aeon_x8 changes only its one legacy sample', () => {
    setup();
    const slugs = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'samples', 'index.json'), 'utf8'));
    const before = Object.fromEntries(slugs.map((slug) => [slug, detect(fixture('samples', slug)).formatId]));
    gas.call('opsDisableAeonX8');
    for (const slug of slugs) {
      const result = detect(fixture('samples', slug));
      if (slug === 'イオンカード__202512') assert.equal(result.status, 'UNKNOWN_CARD_FORMAT');
      else assert.equal(result.formatId, before[slug], slug);
    }
  });

  test('fmt 3: disabling aeon_x8 prevents the issuer note from becoming purpose', () => {
    setup();
    const item = unknown('イオンカード__meisai202504');
    assert.equal(detect(item).formatId, 'aeon_x8');
    const def = gas.call('pinFormatVersion', ['aeon_x8', 1]);
    const parsed = gas.call('parseFile', [item.sheets[0], def,
      {customerId: 'C001', fileId: 'f1', fileNameOriginal: item.fileName}]);
    assert.ok(parsed.txs.some((tx) => String(tx.purpose).includes('ポイント２倍対象')));
    gas.call('opsDisableAeonX8');
    assert.equal(detect(item).status, 'UNKNOWN_CARD_FORMAT');
  });

  test('fmt 4: explanation measures the same samples as the detector', () => {
    setup();
    const item = unknown('イオンカード__meisai202504');
    const def = gas.call('pinFormatVersion', ['aeon_x9', 1]);
    assert.equal(gas.call('explainFormatVerdict_', [def, item.sheets[0], item.fileType]),
      '× 列の条件に合わない。**列数が 8（この形式は 9〜9）**');
  });

  test('fmt 5: disabling a format is idempotent and records its reason', () => {
    setup();
    const first = gas.call('opsDisableAeonX8');
    assert.deepEqual(JSON.parse(JSON.stringify(first.disabledVersions)), [1]);
    const rows = gas.call('loadFormatDefinitions', [{formatId: 'aeon_x8'}]);
    assert.equal(rows[0].enabled, false);
    const master = gas.stubs.getSpreadsheet('master');
    const sheet = master.getSheetByName('カード形式マスター');
    const row = sheet.getDataRange().getValues()[rows[0]._rowNumber - 1];
    assert.equal(row[3], false);
    assert.equal(row[23], 'PURPOSE_READ_FROM_ISSUER_COLUMN');
    assert.ok(row[22]);
    assert.ok(row[33]);
    const audit = master.getSheetByName('監査ログ');
    const before = audit.getLastRow();
    const originalGetRange = sheet.getRange.bind(sheet);
    let writes = 0;
    sheet.getRange = (...args) => {
      const range = originalGetRange(...args);
      const originalSetValue = range.setValue.bind(range);
      range.setValue = (value) => { writes += 1; return originalSetValue(value); };
      return range;
    };
    try {
      assert.deepEqual(JSON.parse(JSON.stringify(gas.call('opsDisableAeonX8').disabledVersions)), []);
    } finally { sheet.getRange = originalGetRange; }
    assert.equal(writes, 0, 'a disabled format must not be written again');
    assert.equal(audit.getLastRow(), before);
  });

  test('fmt 6: gap wording stays stable', () => {
    setup();
    const def = gas.call('pinFormatVersion', ['aupay_family', 1]);
    const item = unknown('auカード__au202509');
    assert.equal(gas.call('explainFormatVerdict_', [def, item.sheets[0], item.fileType]),
      '× 列の条件に合わない。**列数が 6（この形式は 7〜7）**');
  });

  test('fmt 12: reference headers map PayPay amount and purpose across widths', () => {
    setup();
    const target = unknown('ペイペイカード__PAYPAY_detail202502(0000)');
    const reference = unknown('ペイペイカード__detail202503(0000)');
    const base = gas.call('pinFormatVersion', ['paypay_family', 1]);
    const proposal = gas.call('formatProposal_', [target.sheets[0], 'xlsx', 'ペイペイカード',
      base, reference.sheets[0], defs()]);
    assert.equal(proposal.columns.amount.column, 'E');
    assert.equal(proposal.columns.amount.source, 'REFERENCE');
    assert.equal(proposal.columns.purpose.column, 'L');
    assert.equal(proposal.columns.purpose.source, 'REFERENCE');
    assert.deepEqual(JSON.parse(JSON.stringify(proposal.amountCandidates.map((v) => v.column))),
      ['E', 'G', 'H', 'I']);
  });

  test('fmt 13: multiple PayPay amount candidates have no default without reference', () => {
    setup();
    const target = unknown('ペイペイカード__PAYPAY_detail202502(0000)');
    const base = gas.call('pinFormatVersion', ['paypay_family', 1]);
    const proposal = gas.call('formatProposal_', [target.sheets[0], 'xlsx', 'ペイペイカード',
      base, null, defs()]);
    assert.equal(proposal.columns.amount.column, null);
    assert.ok(proposal.amountCandidates.length >= 2);
  });

  test('fmt 14: blank Aplus proposal recognizes numeric compact dates', () => {
    setup();
    const target = unknown('アプラスカード__aplus_meisai_0000_202503');
    const proposal = gas.call('formatProposal_', [target.sheets[0], 'xlsx', 'アプラスカード',
      null, null, defs()]);
    assert.equal(proposal.headerRow, 1);
    assert.equal(proposal.dataStartRow, 2);
    assert.equal(proposal.columns.date.column, 'B');
    assert.equal(proposal.columns.merchant.column, 'C');
    assert.equal(proposal.columns.amount.column, null);
    assert.deepEqual(JSON.parse(JSON.stringify(proposal.amountCandidates.map((v) => v.column))),
      ['D', 'H']);
    assert.equal(proposal.columns.purpose.column, 'J');
  });

  test('fmt 14b: header roles require a majority of matching sample types', () => {
    setup();
    const sheet = {name: '明細', rows: [
      ['利用日', '利用先', '利用金額', '使用用途', '補助'],
      [12345, 777, 100, '用途', new Date('2025-03-01T00:00:00Z')],
      [12346, 778, 200, '用途', new Date('2025-03-02T00:00:00Z')],
      [12347, 779, 300, '用途', new Date('2025-03-03T00:00:00Z')]
    ]};
    const proposal = gas.call('formatProposal_', [sheet, 'xlsx', 'カード', null, null, defs()]);
    assert.equal(proposal.columns.date.column, null);
    assert.equal(proposal.columns.merchant.column, null);
    assert.equal(proposal.columns.amount.column, 'C');
  });

  test('fmt 14c: Aplus diagnosis stays blank with all production formats', () => {
    const {card} = webWorld();
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'target');
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.equal(d.verdict, 'BLANK');
    assert.deepEqual(JSON.parse(JSON.stringify(d.nearest)), []);
    const base = gas.call('pinFormatVersion', ['aupay_family', 1]);
    const oneWord = Object.assign({}, base, {keywordRule: {
      allOf: [{maxRow: 1, keywords: ['利用日', '利用金額'], minMatch: 2}]}});
    const near = gas.call('formatNearest_', [[oneWord], {
      name: '明細', rows: [['利用日', '金額以外'], ['2025/09/01', 100]]
    }, 'xlsx', {}]);
    assert.equal(near.length, 0, '1 語だけ一致した形式は候補にしない');
  });

  test('fmt 14d: tied header candidates select the lower real header', () => {
    setup();
    const rows = Array.from({length: 9}, () => []);
    rows[0] = ['ご利用カード', 'カード番号'];
    rows[4] = ['金融機関', '支店'];
    rows[7] = ['利用日', '利用先', '利用金額', '使用用途'];
    rows[8] = ['2025/09/01', '店名', 100, '用途'];
    assert.equal(gas.call('formatProposalHeaderRow_', [{name: '明細', rows}, null]), 8);
  });

  test('fmt 14e: unreadable reference leaves diagnosis available with warning', () => {
    const {card} = webWorld();
    putUnknown(card, 'auカード__au202509', 'target');
    putUnknown(card, 'auカード__au202508', 'reference', false);
    const process = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG'));
    const row = Array(40).fill(''); row[1] = '2026-09-01'; row[7] = 'reference';
    row[14] = 'aupay_family'; process.appendRow(row);
    const original = gas.context.readFile;
    gas.context.readFile = function(id, ...rest) {
      if (id === 'reference') throw new Error('unreadable');
      return original(id, ...rest);
    };
    try {
      const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
      assert.equal(d.verdict, 'NEAR');
      assert.equal(d.nearest[0].reference, null);
      assert.ok(d.warnings.some((w) => w.code === 'REFERENCE_UNREADABLE'));
      const p = d.proposal;
      const answers = {baseFormatId: p.baseFormatId, formatId: p.formatId,
        formatName: p.formatName, sheetName: p.sheetName, headerRow: p.headerRow,
        dataStartRow: p.dataStartRow,
        columns: {date: 'C', merchant: 'D', amount: 'E', purpose: 'F',
          amountFallback: null},
        acknowledgements: {customerSide: true, amountChoice: true}};
      const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
      assert.ok(preview.warnings.some((w) => w.code === 'REFERENCE_UNREADABLE'));
    } finally { gas.context.readFile = original; }
  });

  test('fmt 10: diagnosis ranks au history and identifies the missing purpose column', () => {
    const {card} = webWorld();
    putUnknown(card, 'auカード__au202509', 'target');
    putUnknown(card, 'auカード__au202508', 'reference', false);
    const process = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG'));
    const row = Array(40).fill(''); row[1] = '2026-09-01'; row[7] = 'reference';
    row[14] = 'aupay_family'; process.appendRow(row);
    const result = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.equal(result.verdict, 'NEAR');
    assert.equal(result.nearest[0].formatId, 'aupay_family');
    assert.ok(result.nearest[0].folderCount >= 1);
    assert.equal(result.purposeGap.kind, 'PURPOSE_COLUMN_ABSENT');
    assert.equal(result.customerSide, true);
    assert.equal(result.proposal.columns.date.column, 'C');
    assert.equal(result.proposal.columns.merchant.column, 'D');
    assert.equal(result.proposal.columns.amount.column, 'E');
    assert.equal(result.proposal.columns.purpose.column, null);
  });

  test('fmt 10b: target process-log format is excluded from reference history', () => {
    const {card} = webWorld();
    putUnknown(card, 'auカード__au202509', 'target');
    putUnknown(card, 'auカード__au202508', 'reference', false);
    const process = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG'));
    for (const [id, date] of [['reference', '2026-09-01'], ['target', '2026-09-02']]) {
      const row = Array(40).fill(''); row[1] = date; row[7] = id;
      row[14] = 'aupay_family'; process.appendRow(row);
    }
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.equal(d.nearest[0].reference.fileId, 'reference');
    assert.equal(d.nearest[0].folderCount, 1);
    const targetReview = gas.call('openReviews', [{fileId: 'target'}])[0];
    gas.call('updateReviewStatus', [targetReview.reviewId, 'RESOLVED', {}]);
    const history = gas.call('formatFolderHistory_',
      [gas.context.DriveApp.getFolderById('card'), 'target', 'C001']);
    assert.equal(history.aupay_family.count, 1,
      '対象を要確認の除外とは独立に履歴から外す');
  });

  test('fmt 10c: unresolved unknown siblings are excluded from reference history', () => {
    const {card} = webWorld();
    putUnknown(card, 'auカード__au202509', 'target');
    putUnknown(card, 'auカード__au202508', 'reference');
    const process = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG'));
    const row = Array(40).fill(''); row[1] = '2026-09-01'; row[7] = 'reference';
    row[14] = 'aupay_family'; process.appendRow(row);
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.equal(d.nearest[0].folderCount, 0);
    assert.equal(d.nearest[0].reference, null);
  });

  test('fmt 11: diagnosis recognizes a purpose value in the Rakuten header', () => {
    const {card} = webWorld();
    putUnknown(card, '楽天カード__enavi202509(0000)', 'target');
    const result = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.equal(result.verdict, 'NEAR');
    assert.equal(result.nearest[0].formatId, 'rakuten_x11');
    assert.deepEqual(JSON.parse(JSON.stringify(result.purposeGap)),
      {kind: 'PURPOSE_HEADER_VALUE', column: 'K', headerText: 'ツール代'});
  });

  test('fmt 13b: folder history outranks keyword ties for PayPay', () => {
    const {card} = webWorld();
    putUnknown(card, 'ペイペイカード__PAYPAY_detail202502(0000)', 'target');
    putUnknown(card, '楽天カード__enavi202508(0000)', 'reference', false);
    const process = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG'));
    const row = Array(40).fill(''); row[1] = '2026-09-01'; row[7] = 'reference';
    row[14] = 'rakuten_x11'; process.appendRow(row);
    const result = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.equal(result.nearest[0].formatId, 'rakuten_x11');
  });

  test('fmt 16: unknown review is returned as a value', () => {
    const {card} = webWorld();
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'target', false);
    const result = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.deepEqual(JSON.parse(JSON.stringify(result)),
      {ok: false, code: 'NOT_FORMAT_UNKNOWN'});
  });

  test('fmt 15: a formerly unknown Aeon file now matches an active format', () => {
    const {card} = webWorld();
    putUnknown(card, 'イオンゴールドカード__meisai202508', 'target');
    const result = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.equal(result.verdict, 'MATCHES_ACTIVE');
    assert.equal(result.matched.formatId, 'aeon_x9');
  });

  test('fmt 16b: folder, file, and role are checked at the Web app boundary', () => {
    const {card} = webWorld();
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'target');
    const other = gas.stubs.createFolder('other',
      {name: '別カード', fileIds: [], subFolderIds: []});
    function errorFor(args) {
      try { gas.call('webAppExplainUnknownFile', args); }
      catch (error) { return error; }
      assert.fail('expected AuthorizationError');
    }
    assert.equal(errorFor(['C001', other.id, 'target']).name, 'AuthorizationError');
    assert.equal(errorFor(['C001', 'card', 'absent']).name, 'AuthorizationError');
    gas.stubs.setActiveUser('reviewer@example.com');
    assert.equal(errorFor(['C001', 'card', 'target']).name, 'AuthorizationError');
  });

  test('fmt 16c: preview rejects a supplied base outside the nearest candidates', () => {
    const {answers} = answersFor('アプラスカード__aplus_meisai_0000_202503');
    answers.baseFormatId = 'saison_x8';
    answers.columns.amount = 'D';
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'DEFINITION_INVALID'));
  });

  test('fmt 16d: a returned NOT_FORMAT_UNKNOWN is shown without a client exception', () => {
    const view = clientEval('formatPreviewView({ok: false, code: "NOT_FORMAT_UNKNOWN"}, null)');
    assert.equal(view.preview, null);
    assert.equal(view.hash, null);
    assert.match(view.notice, /形式不明の要確認がありません/);
  });

  test('fmt 17: diagnosis leaves all master rows and converted files unchanged', () => {
    const {card} = webWorld();
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'target');
    const master = gas.stubs.getSpreadsheet('master');
    const names = [gas.evaluate('CONFIG.SHEET_NAMES.CARD_FORMAT_MASTER'),
      gas.evaluate('CONFIG.SHEET_NAMES.REVIEW'),
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG'),
      gas.evaluate('CONFIG.SHEET_NAMES.PERMANENT_FILE_INDEX')];
    const before = names.map((name) => JSON.stringify(master.getSheetByName(name).getDataRange().getValues()));
    const ids = gas.stubs.getSpreadsheetIds().slice().sort();
    gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    assert.deepEqual(names.map((name) => JSON.stringify(master.getSheetByName(name).getDataRange().getValues())), before);
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), ids);
  });

  function answersFor(slug, overrides = {}) {
    const {card} = webWorld();
    putUnknown(card, slug, 'target');
    const diagnosis = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    const p = diagnosis.proposal;
    const answers = {
      baseFormatId: p.baseFormatId, formatId: p.formatId, formatName: p.formatName,
      sheetName: p.sheetName, headerRow: p.headerRow, dataStartRow: p.dataStartRow,
      columns: {date: p.columns.date.column, merchant: p.columns.merchant.column,
        amount: p.columns.amount.column, purpose: p.columns.purpose.column,
        amountFallback: p.columns.amountFallback.column},
      acknowledgements: {customerSide: false, amountChoice: true}
    };
    Object.assign(answers, overrides);
    return {answers, diagnosis, card};
  }

  test('fmt 20: PayPay preview reads 24 transactions from the selected amount column', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.blocking)), []);
    assert.equal(result.extraction.count, 24);
    assert.ok(result.extraction.total > 0);
    assert.equal(result.extraction.purposeEmptyCount, 0);
    if (result.extraction.billing.status === 'RESOLVED')
      assert.match(result.extraction.billing.yearMonth, /^\d{4}-\d{2}$/);
    assert.ok(result.previewHash);
  });

  test('fmt 20b: resolved billing month is returned as a year-month string', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const original = gas.context.extractBillingYearMonth;
    gas.context.extractBillingYearMonth = () =>
      ({status: 'RESOLVED', year: 2025, month: 2, sources: ['test'], candidates: []});
    try {
      const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
      assert.equal(result.extraction.billing.yearMonth, '2025-02');
    } finally { gas.context.extractBillingYearMonth = original; }
  });

  test('fmt 21: selecting the PayPay fee column blocks zero amount majority', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'F'; answers.columns.purpose = 'L';
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'ZERO_AMOUNT_MAJORITY'));
  });

  test('fmt 22: multiple amount candidates require explicit acknowledgement', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    answers.acknowledgements.amountChoice = false;
    let result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'ACK_AMOUNT_CHOICE_REQUIRED'));
    answers.acknowledgements.amountChoice = true;
    result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(!result.blocking.some((item) => item.code === 'ACK_AMOUNT_CHOICE_REQUIRED'));
  });

  test('fmt 23: customer side purpose column requires acknowledgement', () => {
    const {answers} = answersFor('auカード__au202509');
    answers.columns.purpose = 'F';
    let result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'ACK_CUSTOMER_SIDE_REQUIRED'));
    answers.acknowledgements.customerSide = true;
    result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(!result.blocking.some((item) => item.code === 'ACK_CUSTOMER_SIDE_REQUIRED'));
  });

  test('fmt 24: purpose column is required', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = null;
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'PURPOSE_COLUMN_REQUIRED'));
  });

  test('fmt 24b: month digits are excluded from Rakuten detection keywords', () => {
    const {answers} = answersFor('楽天カード__enavi202509(0000)');
    answers.columns.purpose = 'K'; answers.acknowledgements.customerSide = true;
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.definition.keywords)),
      ['利用日', '利用店名・商品名', '利用者', '支払方法', '利用金額',
        '手数料/利息', '支払総額', '新規サイン', 'ツール代']);
  });

  test('fmt 24c: a positional-only billing source is left blank in a derived format', () => {
    setup();
    const item = unknown('auカード__au202509');
    const sheet = item.sheets[0];
    const base = defs().find((def) => def.formatId === 'aupay_family');
    base.billingRule = {sources: [{kind: 'cell', row: 1, column: 1}]};
    const proposal = gas.call('formatProposal_', [sheet, item.fileType, 'カード', base, null, defs()]);
    const answers = {baseFormatId: base.formatId, formatId: proposal.formatId,
      formatName: proposal.formatName, headerRow: proposal.headerRow,
      dataStartRow: proposal.dataStartRow,
      columns: {date: 'C', merchant: 'D', amount: 'E', purpose: 'F', amountFallback: null},
      acknowledgements: {customerSide: true, amountChoice: true}};
    const derived = gas.call('formatDerivedSpec_', [
      {customerId: 'C001', fileId: 'target', fileName: item.fileName}, item, sheet,
      answers, base, proposal, null]);
    assert.equal(derived.spec.billingRule, null);
  });

  test('fmt 23b: a nonstandard purpose header requires acknowledgement even without a diagnosed purpose gap', () => {
    const {card} = webWorld();
    putUnknown(card, 'ペイペイカード__PAYPAY_detail202502(0000)', 'target');
    replaceFixtureFile('ペイペイカード__PAYPAY_detail202502(0000)', 'target',
      (rows) => { rows[0][11] = ''; });
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    const p = d.proposal;
    const answers = {baseFormatId: p.baseFormatId, formatId: p.formatId,
      formatName: p.formatName, sheetName: p.sheetName, headerRow: p.headerRow,
      dataStartRow: p.dataStartRow,
      columns: {date: 'A', merchant: 'B', amount: 'E', purpose: 'L', amountFallback: null},
      acknowledgements: {customerSide: false, amountChoice: true}};
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'ACK_CUSTOMER_SIDE_REQUIRED'));
    assert.ok(result.warnings.some((item) => item.code === 'PURPOSE_HEADER_NOT_STANDARD'));
  });

  test('fmt 25: active Aeon header and width collision is blocked despite type failure', () => {
    const {card} = webWorld();
    putUnknown(card, 'イオンゴールドカード__meisai202508', 'target');
    replaceFixtureFile('イオンゴールドカード__meisai202508', 'target',
      (rows) => { rows[8][6] = 'abc'; });
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    const p = d.proposal;
    const answers = {baseFormatId: 'aeon_x9', formatId: p.formatId,
      formatName: p.formatName, sheetName: p.sheetName, headerRow: 8, dataStartRow: 9,
      columns: {date: 'A', merchant: 'C', amount: 'G', purpose: 'I', amountFallback: null},
      acknowledgements: {customerSide: false, amountChoice: true}};
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'STATIC_COLLISION'));
  });

  test('fmt 26: proposed format must not capture a valid reference file', () => {
    const {card} = webWorld();
    putUnknown(card, 'auカード__au202508', 'reference', false);
    putUnknown(card, 'auカード__au202508', 'target');
    replaceFixtureFile('auカード__au202508', 'target',
      (rows) => { rows[1][2] = 'abc'; });
    const process = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG'));
    const row = Array(40).fill(''); row[1] = '2026-09-01'; row[7] = 'reference';
    row[14] = 'aupay_family'; process.appendRow(row);
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    const p = d.proposal;
    const answers = {baseFormatId: 'aupay_family', formatId: p.formatId,
      formatName: p.formatName, sheetName: p.sheetName, headerRow: 1, dataStartRow: 2,
      columns: {date: 'C', merchant: 'D', amount: 'E', purpose: 'G', amountFallback: null},
      acknowledgements: {customerSide: false, amountChoice: true}};
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'REFERENCE_COLLISION'));
  });

  test('fmt 28: preview hash changes with answers and is stable for equal inputs', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const first = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const same = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(first.previewHash, same.previewHash);
    answers.formatName += '改';
    const changed = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.notEqual(first.previewHash, changed.previewHash);
    answers.formatName = answers.formatName.slice(0, -1);
    answers.acknowledgements.customerSide = true;
    const acknowledged = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.notEqual(first.previewHash, acknowledged.previewHash);
    answers.acknowledgements.customerSide = false;
    replaceFixtureFile('ペイペイカード__PAYPAY_detail202502(0000)', 'target', () => {});
    const replaced = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.notEqual(first.previewHash, replaced.previewHash);
  });

  test('fmt 27: preview has no master or spreadsheet side effects', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const master = gas.stubs.getSpreadsheet('master');
    const names = [gas.evaluate('CONFIG.SHEET_NAMES.CARD_FORMAT_MASTER'),
      gas.evaluate('CONFIG.SHEET_NAMES.REVIEW'),
      gas.evaluate('CONFIG.SHEET_NAMES.PROCESS_LOG')];
    const before = names.map((name) => JSON.stringify(master.getSheetByName(name).getDataRange().getValues()));
    const ids = gas.stubs.getSpreadsheetIds().slice().sort();
    gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.deepEqual(names.map((name) => JSON.stringify(master.getSheetByName(name).getDataRange().getValues())), before);
    assert.deepEqual(gas.stubs.getSpreadsheetIds().slice().sort(), ids);
  });

  test('fmt 29: au preview and import agree on complemented purpose and each source row', () => {
    const {card} = webWorld();
    putUnknown(card, 'auカード__au202509', 'target');
    const purposeSheet = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PURPOSE_COMPLEMENT'));
    purposeSheet.appendRow(['PR1', 'au202509', '補完された用途', true]);
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    const p = d.proposal;
    const answers = {baseFormatId: p.baseFormatId, formatId: p.formatId,
      formatName: p.formatName, sheetName: p.sheetName, headerRow: p.headerRow,
      dataStartRow: p.dataStartRow,
      columns: {date: 'C', merchant: 'D', amount: 'E', purpose: 'F', amountFallback: null},
      acknowledgements: {customerSide: true, amountChoice: true}};
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(preview.extraction.count, 1);
    assert.equal(preview.extraction.purposeEmptyCount, 0);
    assert.ok(preview.extraction.rows.every((row) =>
      row.purpose === '補完された用途' && row.purposeFilled === true));
    seedWaiting('target', d.fileName);
    assert.equal(gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]).readback, 'OK');
    assert.equal(gas.call('webAppRequeueFormatFiles',
      ['C001', 'card', ['target']]).requeued.length, 1);
    prepareImportRuntime();
    const imported = gas.call('webAppRunImport', ['C001', 'card', {}]);
    assert.equal(imported.done, 1, JSON.stringify(imported));
    const actual = gas.call('getTransactionsForFile_', ['target']);
    assert.equal(actual.length, preview.extraction.count);
    const byRow = new Map(actual.map((tx) => [tx.sourceRow, tx]));
    for (const row of preview.extraction.rows) {
      const tx = byRow.get(row.sourceRow);
      assert.ok(tx, 'sourceRow ' + row.sourceRow);
      assert.equal(tx.originalAmount, row.amount);
      assert.equal(tx.originalMerchant, row.merchant);
      assert.equal(tx.originalPurpose, row.purpose);
      if (tx.planned.b) assert.equal(String(tx.planned.b).slice(0, 10), row.date);
    }
  });

  test('fmt 30: saving a preview writes and reads back a Web app format', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const result = gas.call('webAppSaveFormat', ['C001', 'card', 'target', answers, preview.previewHash]);
    assert.equal(result.saved, true);
    assert.equal(result.readback, 'OK');
    const rows = gas.call('loadFormatDefinitions', [{formatId: answers.formatId}]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].enabled, true);
    assert.equal(rows[0].answers.origin, 'WEBAPP');
  });

  test('fmt 30b: derived cells are concrete and Sheets-style empty readback matches', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const install = gas.context.installCardFormat;
    const readRow = gas.context.readRowByNumber_;
    let written;
    gas.context.installCardFormat = function(spec) {
      written = gas.call('cardFormatRowValues_', [spec, 1, '2026-09-25', 'owner@example.com']);
      return install(spec);
    };
    gas.context.readRowByNumber_ = function(...args) {
      return readRow(...args).map((cell) => cell == null ? '' : cell);
    };
    try {
      const saved = gas.call('webAppSaveFormat',
        ['C001', 'card', 'target', answers, preview.previewHash]);
      assert.equal(saved.readback, 'OK', JSON.stringify(saved.diff));
      assert.ok(written.every((cell) => cell !== null && cell !== undefined));
    } finally {
      gas.context.installCardFormat = install;
      gas.context.readRowByNumber_ = readRow;
    }
    assert.equal(gas.call('formatReadbackCellsEqual_', [
      Array.from({length: 38}, (_, i) => i === 24 ? null : ''),
      Array(38).fill('')]), true);
  });

  test('fmt 32b: a formula-like format name is blocked', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    for (const prefix of ['=', '+', '-', '@']) {
      answers.formatName = prefix + '危険';
      const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
      assert.ok(preview.blocking.some((item) => item.code === 'FORMAT_NAME_REQUIRED'), prefix);
    }
  });

  test('fmt 31: changed format name makes a preview stale without writing', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    answers.formatName += '改';
    const result = gas.call('webAppSaveFormat', ['C001', 'card', 'target', answers, preview.previewHash]);
    assert.equal(result.saved, false);
    assert.equal(result.code, 'PREVIEW_STALE');
    assert.equal(gas.call('loadFormatDefinitions', [{formatId: answers.formatId}]).length, 0);
  });

  test('fmt 33: a lost keyword on write disables the row after readback', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const original = gas.context.installCardFormat;
    gas.context.installCardFormat = function(spec) {
      const broken = JSON.parse(JSON.stringify(spec));
      broken.keywordRule.allOf[0].keywords.pop();
      broken.keywordRule.allOf[0].minMatch -= 1;
      return original(broken);
    };
    let result;
    try {
      result = gas.call('webAppSaveFormat', ['C001', 'card', 'target', answers, preview.previewHash]);
    } finally {
      gas.context.installCardFormat = original;
    }
    const written = gas.call('loadFormatDefinitions', [{formatId: answers.formatId}])[0];
    assert.equal(result.readback, 'MISMATCH', JSON.stringify({
      keywords: written.keywordRule, expected: preview.definition.keywords, diff: result.diff
    }));
    assert.equal(result.disabled, true);
    const row = gas.call('loadFormatDefinitions', [{formatId: answers.formatId}])[0];
    assert.equal(row.enabled, false);
    const audit = gas.stubs.getSpreadsheet('master').getSheetByName('監査ログ')
      .getDataRange().getValues().map((r) => r[2]);
    assert.ok(audit.includes('FORMAT_REGISTER'));
    assert.ok(audit.includes('FORMAT_DISABLE'));
  });

  test('fmt 34: three newly saved formats do not capture other real samples', () => {
    const {card} = webWorld();
    const cases = [
      {slug: 'ペイペイカード__PAYPAY_detail202502(0000)', id: 'pay',
        columns: {date: 'A', merchant: 'B', amount: 'E', purpose: 'L', amountFallback: null},
        ack: {customerSide: false, amountChoice: true}},
      {slug: 'アプラスカード__aplus_meisai_0000_202503', id: 'ap',
        columns: {date: 'B', merchant: 'C', amount: 'D', purpose: 'J', amountFallback: null},
        ack: {customerSide: false, amountChoice: true}},
      {slug: 'auカード__au202509', id: 'au',
        columns: {date: 'C', merchant: 'D', amount: 'E', purpose: 'F', amountFallback: null},
        ack: {customerSide: true, amountChoice: true}}
    ];
    cases.forEach((item) => putUnknown(card, item.slug, item.id));
    const sampleSlugs = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'samples', 'index.json'), 'utf8'));
    const unknownSlugs = fs.readdirSync(path.join(fixtureRoot, 'unknown-formats'))
      .filter((name) => name.endsWith('.json') && name !== 'index.json')
      .map((name) => name.slice(0, -5));
    const all = sampleSlugs.map((slug) => ['samples', slug])
      .concat(unknownSlugs.map((slug) => ['unknown-formats', slug]));
    const baseline = all.map(([group, slug]) => {
      const result = detect(fixture(group, slug));
      return result.status === 'RESOLVED' ? result.formatId : result.status;
    });
    const savedSlugs = new Set();
    cases.forEach((item) => {
      const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', item.id]);
      const p = d.proposal;
      const answers = {baseFormatId: p.baseFormatId, formatId: p.formatId,
        formatName: p.formatName, sheetName: p.sheetName, headerRow: p.headerRow,
        dataStartRow: p.dataStartRow, columns: item.columns, acknowledgements: item.ack};
      const preview = gas.call('webAppPreviewFormat', ['C001', 'card', item.id, answers]);
      assert.deepEqual(JSON.parse(JSON.stringify(preview.blocking)), [], item.id);
      assert.equal(gas.call('webAppSaveFormat',
        ['C001', 'card', item.id, answers, preview.previewHash]).readback, 'OK', item.id);
      savedSlugs.add(item.slug);
      if (item.id === 'au') {
        savedSlugs.add('auカード__au202510');
        savedSlugs.add('auカード__AU202511');
      }
      all.forEach(([group, slug], index) => {
        const result = detect(fixture(group, slug));
        const actual = result.status === 'RESOLVED' ? result.formatId : result.status;
        const allowed = savedSlugs.has(slug);
        if (!allowed) assert.equal(actual, baseline[index], item.id + ': ' + slug);
      });
    });
  });

  function auVariantWithSiblings(siblingSlugs) {
    const {card} = webWorld();
    putUnknown(card, 'auカード__au202509', 'target');
    siblingSlugs.forEach((slug, index) => putUnknown(card, slug, 's' + index));
    const d = gas.call('webAppExplainUnknownFile', ['C001', 'card', 'target']);
    const p = d.proposal;
    const answers = {baseFormatId: p.baseFormatId, formatId: p.formatId,
      formatName: p.formatName, sheetName: p.sheetName, headerRow: p.headerRow,
      dataStartRow: p.dataStartRow,
      columns: {date: 'C', merchant: 'D', amount: 'E', purpose: 'F', amountFallback: null},
      acknowledgements: {customerSide: true, amountChoice: true}};
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.deepEqual(JSON.parse(JSON.stringify(preview.blocking)), []);
    return {answers, preview};
  }

  test('fmt 35: saving the au variant diagnoses both sibling months', () => {
    const {answers, preview} = auVariantWithSiblings([
      'auカード__au202510', 'auカード__AU202511']);
    const saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]);
    assert.equal(saved.readback, 'OK');
    assert.deepEqual(JSON.parse(JSON.stringify(saved.siblings.map((s) => s.verdict))),
      ['MATCHES_NEW', 'MATCHES_NEW']);
  });

  test('fmt 35b: siblings in another folder are excluded', () => {
    const {answers, preview} = auVariantWithSiblings([]);
    const other = gas.stubs.createFolder('other', {name: '別フォルダ', fileIds: [], subFolderIds: []});
    putUnknown(other, 'auカード__au202510', 'outside');
    const saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]);
    assert.ok(!saved.siblings.some((s) => s.fileId === 'outside'));
    assert.ok(!saved.siblingsNotRead.includes('outside'));
  });

  test('fmt 36b: in-progress review is an unresolved sibling', () => {
    const {answers, preview} = auVariantWithSiblings(['auカード__au202510']);
    const review = gas.call('openReviews', [{fileId: 's0'}])[0];
    gas.call('updateReviewStatus', [review.reviewId, 'IN_PROGRESS', {}]);
    const saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]);
    assert.ok(saved.siblings.some((s) => s.fileId === 's0'));
    seedWaiting('s0', 'au202510');
    const listed = gas.call('webAppListFolder', ['C001', 'card']);
    assert.ok(listed.files.some((file) => file.fileId === 's0' && file.formatReviewId));
  });

  test('fmt 36: sibling reading respects the six file limit and the deadline gate', () => {
    const slugs = Array(7).fill('auカード__au202510');
    let scenario = auVariantWithSiblings(slugs);
    let saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', scenario.answers, scenario.preview.previewHash]);
    assert.equal(saved.siblings.length, 6);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.siblingsNotRead)), ['s6']);
    scenario = auVariantWithSiblings(slugs);
    const original = gas.context.webAppFormatNowMs_;
    let calls = 0;
    gas.context.webAppFormatNowMs_ = () => (++calls === 1 ? 0 : 300000);
    try {
      saved = gas.call('webAppSaveFormat',
        ['C001', 'card', 'target', scenario.answers, scenario.preview.previewHash]);
    } finally { gas.context.webAppFormatNowMs_ = original; }
    assert.equal(saved.siblings.length, 0);
    assert.equal(saved.siblingsNotRead.length, 7);
  });

  test('fmt 41: a still unknown file stays open when requeue is requested', () => {
    const {card} = webWorld();
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'target');
    const result = gas.call('webAppRequeueFormatFiles', ['C001', 'card', ['target']]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.requeued)), []);
    assert.deepEqual(JSON.parse(JSON.stringify(result.skipped)),
      [{fileId: 'target', code: 'STILL_UNKNOWN'}]);
    assert.equal(gas.call('openReviews', [{fileId: 'target'}])[0].status, 'OPEN');
  });

  test('fmt 40: requeue closes the review and clears the submitted hash', () => {
    const {answers, diagnosis} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    seedWaiting('target', diagnosis.fileName);
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]).readback, 'OK');
    const auditSheet = gas.stubs.getSpreadsheet('master').getSheetByName('監査ログ');
    const before = auditSheet.getDataRange().getValues().length;
    const result = gas.call('webAppRequeueFormatFiles', ['C001', 'card', ['target']]);
    assert.equal(result.requeued[0].formatId, answers.formatId);
    const review = gas.call('getReviewById', [diagnosis.reviewId]);
    assert.equal(review.status, 'RESOLVED');
    assert.equal(review.resolveOperation, 'REGISTER_FORMAT');
    assert.equal(gas.call('getFileState', ['target']), 'DISCOVERED');
    assert.equal(gas.call('getPermanentFileIndexRecord_', ['target']).values[5], '');
    const added = auditSheet.getDataRange().getValues().slice(before).map((row) => row[2]);
    assert.deepEqual(added, ['REVIEW_RESOLVE', 'FORMAT_REQUEUE']);
    prepareImportRuntime();
    const imported = gas.call('webAppRunImport', ['C001', 'card', {}]);
    assert.equal(imported.done, 1, JSON.stringify(imported));
    assert.equal(gas.call('getProcessLogRecord_', ['target']).values[14], answers.formatId);
  });

  test('fmt 42: requeue limits work and skips IDs outside the folder', () => {
    const {card} = webWorld();
    for (let i = 0; i < 8; i += 1)
      putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'f' + i);
    const result = gas.call('webAppRequeueFormatFiles', ['C001', 'card',
      ['missing', 'f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6']]);
    assert.equal(result.skipped.length, 6);
    assert.equal(result.skipped[0].code, 'NOT_FORMAT_UNKNOWN');
    assert.deepEqual(JSON.parse(JSON.stringify(result.remaining)), ['f5', 'f6']);
  });

  test('fmt 42b: requeue stops before the deadline and returns remaining IDs', () => {
    const {card} = webWorld();
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'f0');
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'f1');
    const original = gas.context.webAppFormatNowMs_;
    let calls = 0;
    gas.context.webAppFormatNowMs_ = () => (++calls < 3 ? 0 : 300000);
    try {
      const result = gas.call('webAppRequeueFormatFiles', ['C001', 'card', ['f0', 'f1']]);
      assert.deepEqual(JSON.parse(JSON.stringify(result.remaining)), ['f1']);
    } finally { gas.context.webAppFormatNowMs_ = original; }
  });

  test('fmt 55: a Web app format can be withdrawn', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const saved = gas.call('webAppSaveFormat', ['C001', 'card', 'target', answers, preview.previewHash]);
    assert.equal(saved.readback, 'OK');
    const result = gas.call('webAppWithdrawFormat', ['C001', answers.formatId]);
    assert.equal(result.withdrawn, true);
    const row = gas.call('loadFormatDefinitions', [{formatId: answers.formatId}])[0];
    assert.equal(row.enabled, false);
    const source = unknown('ペイペイカード__PAYPAY_detail202502(0000)');
    assert.equal(detect(source).status, 'UNKNOWN_CARD_FORMAT');
  });

  test('fmt 55b: withdrawing an already disabled Web app format does not audit again', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]).readback, 'OK');
    gas.call('webAppWithdrawFormat', ['C001', answers.formatId]);
    const audit = gas.stubs.getSpreadsheet('master').getSheetByName('監査ログ');
    const before = audit.getDataRange().getValues().length;
    const result = gas.call('webAppWithdrawFormat', ['C001', answers.formatId]);
    assert.equal(result.code, 'NOT_ACTIVE');
    assert.equal(audit.getDataRange().getValues().length, before);
  });

  test('fmt 32: a withdrawn format ID cannot be reused', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]).readback, 'OK');
    gas.call('webAppWithdrawFormat', ['C001', answers.formatId]);
    const again = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(again.blocking.some((item) => item.code === 'FORMAT_ID_TAKEN'));
  });

  test('fmt 52: RETURN_TO_CUSTOMER is not offered for other review types', () => {
    webWorld();
    const review = gas.call('registerReview', [{reviewType: 'EMPTY_FILE',
      customerId: 'C001', fileId: 'other'}]);
    assert.throws(() => gas.call('resolveFileReview', [review.reviewId,
      'RETURN_TO_CUSTOMER', {role: 'SYSTEM_ADMIN'}]), /is not offered/);
  });

  test('fmt 50: customer correction resolves the file into CUSTOMER_FIX_REQUIRED', () => {
    const {card} = webWorld();
    const item = putUnknown(card, '楽天カード__enavi202509(0000)', 'target');
    seedWaiting('target', item.fileName);
    const review = gas.call('openReviews', [{fileId: 'target'}])[0];
    const result = gas.call('webAppReturnFileToCustomer',
      ['C001', 'card', 'target', 'PURPOSE_HEADER_VALUE', 'K列の見出しを修正']);
    assert.equal(result.returned, true);
    assert.equal(gas.call('getFileState', ['target']), 'CUSTOMER_FIX_REQUIRED');
    const settled = gas.call('getReviewById', [review.reviewId]);
    assert.equal(settled.status, 'RESOLVED');
    assert.equal(settled.resolveOperation, 'RETURN_TO_CUSTOMER');
    const process = gas.call('getProcessLogRecord_', ['target']);
    assert.ok(String(process.values[22]).includes('SOURCE_REQUIRES_CUSTOMER_FIX'));
  });

  test('fmt 56: code installed formats cannot be withdrawn', () => {
    webWorld();
    const result = gas.call('webAppWithdrawFormat', ['C001', 'aupay_family']);
    assert.deepEqual(JSON.parse(JSON.stringify(result)),
      {withdrawn: false, code: 'NOT_WEBAPP_FORMAT'});
    assert.equal(gas.call('loadFormatDefinitions', [{formatId: 'aupay_family'}])[0].enabled, true);
  });

  test('fmt 60: folder list reads unknown reviews only for review waiting files', () => {
    const {card} = webWorld();
    putUnknown(card, 'アプラスカード__aplus_meisai_0000_202503', 'target');
    const original = gas.context.openReviews;
    gas.context.openReviews = () => { throw new Error('should not read reviews'); };
    try {
      const listed = gas.call('webAppListFolder', ['C001', 'card']);
      assert.equal(listed.files[0].formatReviewId, null);
    } finally { gas.context.openReviews = original; }
    const row = Array(13).fill(''); row[0] = 'target'; row[1] = 'C001';
    row[3] = 'REVIEW_WAIT';
    gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.PERMANENT_FILE_INDEX')).appendRow(row);
    const listed = gas.call('webAppListFolder', ['C001', 'card']);
    assert.ok(listed.files[0].formatReviewId);
  });

  test('fmt 70: save remains disabled for blocking, stale input, or missing acknowledgements', () => {
    assert.equal(clientEval("formatCanSave({blocking: [{code:'NO_TRANSACTIONS'}], previewHash:'h'}, 'h', {customerSide:true,amountChoice:true})"), false);
    assert.equal(clientEval("formatCanSave({blocking: [], previewHash:'h'}, null, {customerSide:true,amountChoice:true})"), false);
    assert.equal(clientEval("formatCanSave({blocking: [], previewHash:'h', requiresCustomerSide:true}, 'h', {customerSide:false,amountChoice:true})"), false);
    assert.equal(clientEval("formatCanSave({blocking: [], previewHash:'h', requiresAmountChoice:true}, 'h', {customerSide:true,amountChoice:false})"), false);
    assert.equal(clientEval("formatCanSave({blocking: [], previewHash:'h'}, 'h', {customerSide:true,amountChoice:true})"), true);
  });

  test('fmt 71: every blocking code has its specified Japanese message', () => {
    for (const code of ['DEFINITION_INVALID', 'FORMAT_ID_INVALID', 'FORMAT_ID_TAKEN',
      'FORMAT_NAME_REQUIRED', 'HEADER_ROW_INVALID', 'DATA_START_INVALID',
      'COLUMN_OUT_OF_RANGE', 'COLUMN_ROLE_DUPLICATE', 'PURPOSE_COLUMN_REQUIRED',
      'TOO_FEW_KEYWORDS', 'NOT_MATCHING_TARGET', 'TARGET_AMBIGUOUS',
      'STATIC_COLLISION', 'REFERENCE_COLLISION', 'NO_TRANSACTIONS',
      'ZERO_AMOUNT_MAJORITY', 'ACK_CUSTOMER_SIDE_REQUIRED',
      'ACK_AMOUNT_CHOICE_REQUIRED', 'PREVIEW_STALE']) {
      const message = clientEval(`formatBlockingMessage(${JSON.stringify(code)}, '詳細')`);
      assert.equal(typeof message, 'string', code);
      assert.ok(message.length > 10, code);
      assert.ok(!message.includes('undefined'), code);
    }
    assert.ok(clientEval("formatBlockingMessage('FUTURE_CODE')").includes('FUTURE_CODE'));
    assert.ok(clientEval("formatBlockingMessage('COLUMN_ROLE_DUPLICATE','date/amount')").includes('利用日と金額'));
    assert.ok(!clientEval("formatBlockingMessage('FORMAT_ID_TAKEN',null,'new_x6')").includes('「」'));
    assert.ok(!clientEval("formatBlockingMessage('NOT_MATCHING_TARGET',{stage:'COLUMNS',width:{actual:6,min:7,max:7}})").includes('{'));
    assert.ok(!clientEval("(state.formatDiagnosis={nearest:[{formatId:'aupay_family',formatName:'auカード'}]},formatBlockingMessage('TARGET_AMBIGUOUS',['aupay_family']))").includes('aupay_family'));
    assert.ok(clientEval("(state.formatPreview={formatNames:[{formatId:'active_x',formatName:'登録済み形式'}]},formatBlockingMessage('STATIC_COLLISION','active_x'))").includes('登録済み形式'));
  });

  test('fmt 74: failed save response never becomes saved state', () => {
    const result = clientEval("formatSaveResult({ok:false,code:'NOT_FORMAT_UNKNOWN'})");
    assert.equal(result.saved, null);
    assert.equal(result.close, true);
    assert.ok(result.notice.includes('要確認'));
  });

  test('fmt 75: purpose acknowledgement uses the selected grid header', () => {
    const d = {customerSide: false, grid: {columnLetters: ['A','B'],
      rowNumbers: [1,2], cells: [['使用用途','店名'],['別の見出し','店名']]},
      proposal: {headers: {A:'使用用途'}}};
    const a = {headerRow: 2, columns: {purpose: 'A'}};
    assert.equal(clientEval(`formatPurposeAcknowledgement(${JSON.stringify(d)},${JSON.stringify(a)}).required`), true);
    a.headerRow = 1; d.grid.cells[0][0] = '　使用用途 ';
    assert.equal(clientEval(`formatPurposeAcknowledgement(${JSON.stringify(d)},${JSON.stringify(a)}).required`), false);
  });

  test('fmt 76: stale preview responses are ignored', () => {
    assert.equal(clientEval("formatPreviewIsCurrent('{\"formatId\":\"a\"}',{formatId:'b'})"), false);
    assert.equal(clientEval("formatPreviewIsCurrent('{\"formatId\":\"a\"}',{formatId:'a'})"), true);
  });

  test('fmt 77: blocking detail is translated for role and ID', () => {
    assert.ok(clientEval("formatBlockingMessage('COLUMN_ROLE_DUPLICATE','date/amount')").includes('利用日と金額'));
    assert.ok(clientEval("formatBlockingMessage('FORMAT_ID_TAKEN',null,'new_x6')").includes('new_x6'));
  });

  test('fmt 78: requeue result reports remaining count', () => {
    assert.ok(clientEval("formatRequeueMessage({requeued:[{fileId:'a'}],remaining:['b'],skipped:[]})")
      .includes('残り 1 件'));
  });

  test('fmt 78b: reference amount remains a selectable choice', () => {
    const result = clientEval("formatAmountChoices({columns:{amount:{column:'A',source:'REFERENCE'}},amountCandidates:[{column:'B',header:'利用金額'},{column:'C',header:'支払金額'}]}," +
      "{headerRow:1,columns:{amount:'B'}},{rowNumbers:[1],columnLetters:['A','B','C'],cells:[['参照額','利用金額','支払金額']]})");
    assert.equal(result[0].column, 'A');
    assert.equal(result[0].header, '参照額');
  });

  test('fmt 79: purpose header normalization preserves internal whitespace', () => {
    for (const header of ['使用 用途', '使用　用途', '使用\n用途']) {
      assert.equal(clientEval(`formatNormalizeHeader(${JSON.stringify(header)})`),
        gas.call('normalizeMerchant', [header]));
      assert.equal(clientEval(`formatPurposeAcknowledgement({customerSide:false,grid:{rowNumbers:[1],columnLetters:['A'],cells:[[${JSON.stringify(header)}]]}},{headerRow:1,columns:{purpose:'A'}}).required`), true);
    }
    assert.equal(clientEval("formatPurposeAcknowledgement({customerSide:false,grid:{rowNumbers:[1],columnLetters:['A'],cells:[['　使用用途 ']]}},{headerRow:1,columns:{purpose:'A'}}).required"), false);
  });

  test('fmt 80: preview separates rows before the data start from excluded details', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(result.extraction.excludedBeforeStart, answers.dataStartRow - 1);
    assert.ok(result.extraction.excluded.every((item) => item.ruleId !== '_rowRange'));
    const warning = result.warnings.find((item) => item.code === 'EXCLUDED_ROWS');
    assert.equal(warning ? warning.detail : 0, result.extraction.excluded.length);
  });

  test('fmt 81: no purpose column does not create header warnings or header acknowledgement', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = null;
    const result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.ok(result.blocking.some((item) => item.code === 'PURPOSE_COLUMN_REQUIRED'));
    assert.ok(!result.warnings.some((item) => item.code === 'PURPOSE_HEADER_NOT_STANDARD'));
    assert.ok(!result.blocking.some((item) => item.code === 'ACK_CUSTOMER_SIDE_REQUIRED'));
  });

  test('fmt 82: editing an answer preserves the panel and current control', () => {
    assert.equal(clientEval("(state.formatAnswers={formatId:'old'},state.formatPreview={previewHash:'h'},state.formatHash='h',renderFormatPanel=function(){throw Error('panel replaced')},formatUpdateAnswer(function(){state.formatAnswers.formatId='new'}),state.formatAnswers.formatId+'|'+state.formatHash)"), 'new|null');
  });

  browserAsyncTest('fmt 83: requeue keeps the diagnosis without rediagnosing', async () => {
    const world = mountedFormatWorld({webAppRequeueFormatFiles: {
      ok: true, requeued: [{fileId: 'target'}], remaining: ['remaining'], skipped: []},
      webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], total: 0, limit: 20}});
    world.ui.state.formatSaved = {saved: true, formatId: 'paypay_new',
      readback: 'OK', after: {count: 1, total: 100}, siblings: [
        {fileId: 'remaining', fileName: 'remaining', verdict: 'MATCHES_NEW'}]};
    world.ui.state.formatSelectedIds = ['target', 'remaining'];
    world.ui.renderFormatPanel();
    const pending = control(world, 'button', '取込待ちに戻す').fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await pending;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(world.ui.state.formatFileId, 'target');
    assert.equal(JSON.stringify(world.ui.state.formatSelectedIds), '["remaining"]');
    assert.ok(!world.calls.some((call) => call.name === 'webAppExplainUnknownFile'));
  });

  test('fmt 84: excluded reasons are human readable', () => {
    assert.equal(clientEval("formatExcludedReason('_dateAmountEmpty')"), '利用日と金額が空');
    assert.equal(clientEval("formatExcludedReason('smbc_total')"), '除外の規則「smbc_total」');
  });

  test('fmt 85: target mismatch names the failed type and strips emphasis', () => {
    const gap = {stage:'COLUMNS', width:{actual:6,min:6,max:6}, samplesFound:true,
      typeFailures:[{index:0,type:'date',bad:2,of:4}]};
    assert.ok(clientEval(`formatGapMessage(${JSON.stringify(gap)})`).includes('1列目が日付でない行 2/4'));
    assert.ok(!clientEval("formatGapText('**列数が違います**')").includes('**'));
  });

  test('fmt 86: readback signature still compares rows excluded before start', () => {
    const extraction = {count:0,total:0,excluded:[],category:{category:1}};
    const one = gas.call('formatExtractionSignature_', [extraction, [],
      [{sourceRow:1,ruleId:'_rowRange',cells:['A']}]]);
    const two = gas.call('formatExtractionSignature_', [extraction, [],
      [{sourceRow:1,ruleId:'_rowRange',cells:['B']}]]);
    assert.notEqual(one, two);
  });

  test('fmt 87: target mismatch covers missing samples, wrong file type, and invalid definition', () => {
    assert.ok(clientEval("formatGapMessage({stage:'COLUMNS',width:{actual:5,min:6,max:6},samplesFound:false})").includes('見本行'));
    assert.ok(clientEval("formatGapMessage({stage:'FILE_TYPE'})").includes('ファイル種別'));
    assert.ok(clientEval("formatGapMessage({stage:'INVALID'})").includes('定義'));
  });

  test('fmt 88: definition problems are listed and required columns are named before preview', () => {
    assert.ok(clientEval("formatBlockingMessage('DEFINITION_INVALID',['問題A','問題B'])").includes('\n・問題B'));
    assert.equal(clientEval("formatRequiredColumnMessage({columns:{date:null,merchant:'B',amount:'C'}})"),
      '利用日の列を選んでください');
    const world = mountedFormatWorld();
    world.ui.state.formatAnswers.columns.date = null;
    world.ui.renderFormatPanel();
    control(world, 'button', '試し読み').fire('click');
    assert.ok(world.ids['format-body'].textContent.includes('利用日の列を選んでください'));
    assert.ok(!world.calls.some((call) => call.name === 'webAppPreviewFormat'));
  });

  browserAsyncTest('fmt 89: opening another format or closing asks before losing save', async () => {
    const world = mountedFormatWorld();
    world.ui.state.formatSaved = {saved: true, formatId: 'paypay_new',
      readback: 'OK', after: {count: 1, total: 100}, siblings: []};
    let pending = world.ui.openFormat('another');
    assert.equal(world.ids['confirm-dialog'].open, true);
    world.ids['confirm-cancel'].fire('click'); await pending;
    assert.equal(world.ui.state.formatFileId, 'target');
    pending = world.ids['format-close'].fire('click')[0];
    assert.equal(world.ids['confirm-dialog'].open, true);
    world.ids['confirm-cancel'].fire('click'); await pending;
    assert.equal(world.ui.state.formatSaved.formatId, 'paypay_new');
  });

  test('fmt 90: rejected save makes its old preview unsavable and shows blocking', () => {
    const result = clientEval("(state.formatPreview={blocking:[],previewHash:'h'},state.formatHash='h',formatApplySaveFailure({saved:false,blocking:[{code:'NO_TRANSACTIONS'}]}),[state.formatHash,state.formatPreview.blocking[0].code,formatCanSave(state.formatPreview,state.formatHash,{})])");
    assert.deepEqual(result, [null, 'NO_TRANSACTIONS', false]);
  });

  test('fmt 91: import busy prevents answer changes and saved checks are disabled', () => {
    const world = mountedFormatWorld();
    world.ui.state.formatSaved = {saved: true, formatId: 'paypay_new',
      readback: 'OK', after: {count: 1, total: 100}, siblings: []};
    world.ui.renderFormatPanel();
    world.ui.state.importBusy = true;
    world.ui.renderSelection();
    assert.equal(control(world, 'label', '登録した形式に一致').querySelector('input').disabled, true);
    const previous = world.ui.state.formatAnswers.formatId;
    change(world, '形式 ID', 'input', 'changed');
    assert.equal(world.ui.state.formatAnswers.formatId, previous);
  });

  browserAsyncTest('fmt 92: review confirmation cancels format action and withdrawal uses saved ID', async () => {
    const world = mountedFormatWorld({webAppWithdrawFormat: {withdrawn: true},
      webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], total: 0, limit: 20}});
    world.ui.state.formatSaved = {saved: true, formatId: 'saved_id',
      readback: 'OK', after: {count: 1, total: 100}, siblings: []};
    world.ui.renderFormatPanel();
    const pending = control(world, 'button', 'この登録を取り消す').fire('click')[0];
    const row = world.document.createElement('tr'); row.dataset.reviewId = 'r1';
    const box = world.document.createElement('input'); box.className = 'review-select'; box.checked = true;
    const partner = world.document.createElement('input'); partner.className = 'partner-input';
    partner.value = '店A'; row.appendChild(box); row.appendChild(partner); world.root.appendChild(row);
    world.ui.state.selectedReviewIds.add('r1');
    world.ui.state.partnerInputs.set('r1', '店A');
    world.ui.state.reviews = [{reviewId: 'r1', fileId: 'target', merchantOriginal: '店A',
      merchantNormalized: '店A', fileName: 'target', sourceRow: 2}];
    world.ids['resolve-button'].disabled = false;
    world.ids['resolve-button'].fire('click');
    await pending;
    assert.ok(!world.calls.some((call) => call.name === 'webAppWithdrawFormat'));
    const retry = control(world, 'button', 'この登録を取り消す').fire('click')[0];
    world.ids['confirm-submit'].fire('click'); await retry;
    assert.equal(world.calls.find((call) => call.name === 'webAppWithdrawFormat').args[1], 'saved_id');
  });

  // 要確認の表（spec_webapp_bulk_reviews §2.3）。表を作り直すと、500 行の下のほうを
  // 見ながらチェックした瞬間に先頭へ戻される。選択と一括入力はその場で合わせる。
  test('bulk 20: チェック・全選択・一括入力で表を作り直さず、絞り込みでは選択を外す', () => {
    const world = browserWorld({});
    const {state, renderSelection} = world.ui;
    state.reviews = ['a', 'b', 'c'].map((id, index) => ({reviewId: id, fileId: 'f',
      fileName: 'f.csv', sourceRow: index + 2, merchantOriginal: '店' + id,
      merchantNormalized: '店' + id.toUpperCase(), candidates: []}));
    state.partnerTotal = 3; state.reviewLimit = 500;
    renderSelection();
    const table = world.ids['review-table'];
    const wrap = table.children[0];
    const boxes = table.querySelectorAll('.review-select');
    assert.equal(boxes.length, 3);
    boxes[1].checked = true; boxes[1].fire('change');
    assert.equal(table.children[0], wrap, 'チェックで表を作り直した');
    assert.deepEqual(Array.from(state.selectedReviewIds), ['b']);
    const selectAll = table.querySelector('#review-select-all');
    assert.equal(selectAll.indeterminate, true);
    assert.ok(world.ids['review-count'].textContent.includes('選択 1 件'));
    world.ids['bulk-partner'].value = ' Amazon ';
    world.ids['bulk-apply'].fire('click');
    assert.equal(table.children[0], wrap, '一括入力で表を作り直した');
    assert.deepEqual(table.querySelectorAll('.partner-input').map((input) => input.value),
      ['', 'Amazon', '']);
    selectAll.checked = true; selectAll.fire('change');
    assert.equal(table.children[0], wrap, '全選択で表を作り直した');
    assert.deepEqual(boxes.map((box) => box.checked), [true, true, true]);
    world.ids['review-filter'].value = '店a';
    world.ids['review-filter'].fire('input');
    assert.deepEqual(Array.from(state.selectedReviewIds), [], '絞り込みで選択を外す');
    assert.equal(state.partnerInputs.get('b'), 'Amazon', '取引先欄の値は残す');
  });

  test('fmt 93: diagnosis warnings appear before inputs and customer acknowledgement remains', () => {
    const world = mountedFormatWorld();
    world.ui.state.formatDiagnosis.warnings = [{code: 'REFERENCE_UNREADABLE'}];
    world.ui.state.formatDiagnosis.customerSide = true;
    world.ui.state.formatDiagnosis.nearest = [{formatId: 'base', formatName: '土台'}];
    world.ui.state.formatDiagnosis.purposeGap = {kind: 'PURPOSE_COLUMN_ABSENT'};
    world.ui.state.formatDiagnosis.proposal.columns.amountFallback.source = null;
    world.ui.state.formatRegistrationOpen = true;
    world.ui.renderFormatPanel();
    const body = world.ids['format-body'].textContent;
    assert.ok(body.includes('参照ファイル'));
    assert.ok(body.indexOf('参照ファイル') < body.indexOf('形式 ID'));
    assert.ok(control(world, 'label', '入力ミスを様式として登録することを理解した'));
    gridChange(world, 'E 列の役割', 'date');
    assert.equal(world.ui.state.formatAnswers.columns.date, 'E');
  });

  test('fmt 94: changing a column invalidates the preview without an exception', () => {
    const world = mountedFormatWorld();
    const selects = [gridControl(world, 'E 列の役割')];
    assert.ok(selects.length >= 1);
    selects[0].value = 'date';
    selects[0].fire('change');
    assert.equal(world.ui.state.formatPreview, null);
    assert.equal(world.ui.state.formatHash, null);
    assert.equal(world.ui.state.formatSaveButton.disabled, true);
    assert.equal(world.ui.state.formatAnswers.columns.date, 'E');
  });

  test('fmt 95: amount choice preserves the reference option after redraw', () => {
    const world = mountedFormatWorld();
    const {state, renderFormatPanel} = world.ui;
    state.formatDiagnosis.proposal.columns.amount = {column: 'C', source: 'REFERENCE'};
    state.formatDiagnosis.proposal.amountCandidates = [
      {column: 'D', header: '使用用途'}, {column: 'E', header: '予備'}];
    renderFormatPanel();
    const available = () => ['A', 'B', 'C', 'D', 'E'].filter((letter) =>
      !gridControl(world, letter + ' 列の役割').children.find((option) => option.value === 'amount').disabled);
    assert.deepEqual(available(), ['C', 'D', 'E']);
    gridChange(world, 'E 列の役割', 'amount');
    assert.equal(state.formatHash, null);
    assert.equal(state.formatPreview, null);
    renderFormatPanel();
    assert.deepEqual(available(), ['C', 'D', 'E']);
    assert.equal(state.formatAnswers.columns.amount, 'E');
  });

  browserAsyncTest('fmt 96: final review keeps the focused format input node', async () => {
    const world = mountedFormatWorld({webAppFinalReview: {destinationSpreadsheetId: 'dest',
      reconciliation: {files: [], totals: {balanced: true}, problems: []}, rows: [], headers: []}});
    world.ui.state.lastCompletedDestinationSpreadsheetId = 'dest';
    const field = control(world, 'label', '形式 ID').querySelector('input');
    field.focused = true;
    await world.ui.loadFinalReview();
    assert.equal(control(world, 'label', '形式 ID').querySelector('input'), field);
    assert.equal(field.focused, true);
  });

  // 最終確認の結論は、押したボタンのすぐ下にも出す。Web アプリは Google のページに
  // 埋め込まれていて、画面下の欄までの自動スクロールが外側のページに届かない（2026-10-03）。
  browserAsyncTest('final 19: a balanced final review says so right under the buttons', async () => {
    const world = mountedFormatWorld({webAppFinalReview: {destinationSpreadsheetId: 'dest',
      reconciliation: {files: [], totals: {balanced: true}, problems: []}, rows: [], headers: []}});
    world.ui.state.lastCompletedDestinationSpreadsheetId = 'dest';
    await world.ui.loadFinalReview();
    const summary = world.ids['final-summary'];
    assert.equal(summary.hidden, false);
    assert.ok(summary.className.split(' ').includes('ok'), summary.className);
    assert.ok(summary.textContent.includes('明細と一致しました'), summary.textContent);
    assert.ok(summary.textContent.includes('Excel をダウンロードできます'), summary.textContent);
  });

  browserAsyncTest('final 20: an unbalanced final review names the problem count under the buttons', async () => {
    const world = mountedFormatWorld({webAppFinalReview: {destinationSpreadsheetId: 'dest',
      reconciliation: {files: [], totals: {balanced: false}, problems: [
        {kind: 'MISSING', txId: 'TX_A', amount: 100}, {kind: 'DUPLICATE', txId: 'TX_B', rowNumbers: [5, 6]}]},
      rows: [], headers: []}});
    world.ui.state.lastCompletedDestinationSpreadsheetId = 'dest';
    await world.ui.loadFinalReview();
    const summary = world.ids['final-summary'];
    assert.equal(summary.hidden, false);
    assert.ok(summary.className.split(' ').includes('ng'), summary.className);
    assert.ok(summary.textContent.includes('一致しません（問題 2 件）'), summary.textContent);
  });

  browserAsyncTest('final 21: a failed final review hides the summary and shows the error', async () => {
    const world = mountedFormatWorld({webAppFinalReview: new Error('読めませんでした')});
    world.ui.state.lastCompletedDestinationSpreadsheetId = 'dest';
    await world.ui.loadFinalReview();
    assert.equal(world.ids['final-summary'].hidden, true);
    assert.ok(world.ids.notice.textContent.includes('読めませんでした'));
  });

  browserAsyncTest('fmt 97: uncertain save is shown inside the panel and rediagnosed', async () => {
    const world = mountedFormatWorld({webAppSaveFormat: new Error('connection lost'),
      webAppExplainUnknownFile: formatBrowserDiagnosis()});
    const button = control(world, 'button', '保存して有効にする');
    assert.equal(button.disabled, false);
    const pending = button.fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await pending;
    assert.ok(world.ids['format-body'].textContent.includes('保存できたか確かめられません'));
    assert.ok(world.calls.some((call) => call.name === 'webAppExplainUnknownFile'));
    assert.equal(world.ui.state.formatHash, null);
  });

  test('fmt 98: unreadable sibling is reported after the format is saved', () => {
    const {answers, preview} = auVariantWithSiblings(['auカード__au202510']);
    const original = gas.context.readFile;
    gas.context.readFile = (...args) => {
      if (args[0] === 's0') throw new Error('sibling read failed');
      return original(...args);
    };
    let saved;
    try { saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]); }
    finally { gas.context.readFile = original; }
    assert.equal(saved.saved, true);
    assert.equal(saved.readback, 'OK');
    assert.equal(JSON.stringify(saved.siblingsNotRead), '["s0"]');
  });

  browserAsyncTest('fmt 99: changing folders asks before losing a saved result', async () => {
    const world = mountedFormatWorld();
    world.ui.state.formatSaved = {saved: true, formatId: 'paypay_new',
      readback: 'OK', after: {count: 1, total: 100}, siblings: []};
    const pending = world.ui.chooseFolder('other');
    assert.equal(world.ids['confirm-dialog'].open, true);
    world.ids['confirm-cancel'].fire('click');
    await pending;
    assert.equal(world.ui.state.selectedFolderId, 'card');
    assert.equal(world.ui.state.formatSaved.formatId, 'paypay_new');
  });

  test('fmt 100: completed target is absent from the remaining list', () => {
    const world = mountedFormatWorld();
    world.ui.state.formatSaved = {saved: true, formatId: 'paypay_new',
      readback: 'OK', after: {count: 1, total: 100},
      siblings: [{fileId: 's0', fileName: 'sibling', verdict: 'MATCHES_NEW'}]};
    world.ui.state.formatRequeueRemaining = true;
    world.ui.state.formatSelectedIds = ['s0'];
    world.ui.renderFormatPanel();
    assert.ok(!world.ids['format-body'].textContent.includes('PAYPAY detail202502：登録した形式に一致'));
    assert.ok(world.ids['format-body'].textContent.includes('sibling'));
  });

  test('fmt 101: date review entries determine REVIEW_ROWS count', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const original = gas.context.inferYearsForFile;
    gas.context.inferYearsForFile = (...args) => {
      const result = original(...args);
      result.rowIssues = [{code: 'YEAR_INFERENCE_REVIEW', sourceRow: 2}];
      return result;
    };
    let result;
    try { result = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]); }
    finally { gas.context.inferYearsForFile = original; }
    assert.equal(result.extraction.category.category, 3);
    assert.ok(result.warnings.some((item) => item.code === 'REVIEW_ROWS' && item.detail > 0));
  });

  test('fmt 102: UI checks do not inspect function source text', () => {
    const source = fs.readFileSync(__filename, 'utf8');
    assert.doesNotMatch(source, /clientEval\(['"`]String\(/);
    assert.doesNotMatch(source, /source\.includes\(/);
  });

  test('fmt 103: row and column edits refresh the grid and headings in place', () => {
    const world = mountedFormatWorld();
    const table = world.ids['format-body'].querySelector('table');
    const select = gridControl(world, 'A 列の役割');
    gridChange(world, '2 行目の役', 'header');
    assert.equal(world.ids['format-body'].querySelector('table'), table);
    assert.equal(gridControl(world, 'A 列の役割'), select);
    assert.equal(table.children[2].className, 'format-header');
    gridChange(world, '3 行目の役', 'start');
    assert.equal(table.children[3].className, 'format-start');
    gridChange(world, 'E 列の役割', 'date');
    assert.equal(gridControl(world, 'E 列の役割').value, 'date');
    assert.ok(!world.ids['format-body'].textContent.includes('合計 ¥'));
  });

  browserAsyncTest('fmt 104: diagnosis error appears in the scrolled panel', async () => {
    const world = mountedFormatWorld({webAppExplainUnknownFile: new Error('診断失敗')});
    await world.ui.openFormat('target');
    assert.equal(world.ids['format-panel'].scrolled, true);
    assert.ok(world.ids['format-body'].textContent.includes('診断失敗'));
    assert.equal(world.ids.notice.textContent.includes('診断失敗'), false);
    assert.equal(world.ids['format-close'].disabled, false);
  });

  test('fmt 105: optional amount source and customer correction remain available', () => {
    const world = mountedFormatWorld();
    world.ui.state.formatDiagnosis.customerSide = true;
    world.ui.state.formatDiagnosis.nearest = [{formatId: 'base', formatName: '土台'}];
    world.ui.state.formatDiagnosis.purposeGap = {kind: 'PURPOSE_COLUMN_ABSENT'};
    world.ui.state.formatDiagnosis.proposal.columns.amountFallback.source = null;
    world.ui.state.formatRegistrationOpen = true;
    world.ui.renderFormatPanel();
    assert.equal(world.ui.state.formatAnswers.columns.amountFallback, null);
    gridChange(world, 'E 列の役割', 'amountFallback');
    assert.equal(world.ui.state.formatAnswers.columns.amountFallback, 'E');
    assert.ok(control(world, 'button', '顧客に修正を依頼する'));
    assert.ok(clientEval("formatBlockingMessage('NOT_MATCHING_TARGET',{stage:'MATCH'})")
      .includes('このシートには当たります'));
  });

  browserAsyncTest('fmt 106: import locks the format controls until its reply', async () => {
    const world = mountedFormatWorld({webAppRunImport: {defer: true},
      webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], total: 0, limit: 20}});
    world.ui.state.customers = [{customerId: 'C001', customerName: '顧客一', canImport: true}];
    world.ui.renderSelection();
    const pending = world.ids['import-button'].fire('click')[0];
    assert.equal(world.pending.length, 1);
    assert.equal(control(world, 'label', '形式 ID').querySelector('input').disabled, true);
    assert.equal(world.ids['format-close'].disabled, true);
    world.pending.shift().reply({done: 0, remaining: 0, fileResults: []});
    await pending;
    const field = control(world, 'label', '形式 ID').querySelector('input');
    assert.equal(field.disabled, false);
    assert.equal(field.value, world.ui.state.formatAnswers.formatId);
  });

  browserAsyncTest('fmt 107: uncertain save can withdraw the matching active format', async () => {
    const diagnosis = formatBrowserDiagnosis();
    diagnosis.verdict = 'MATCHES_ACTIVE';
    diagnosis.matched = {formatId: 'paypay_new', formatName: 'PayPay 新'};
    const world = mountedFormatWorld({webAppSaveFormat: new Error('connection lost'),
      webAppExplainUnknownFile: diagnosis, webAppWithdrawFormat: {withdrawn: true},
      webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], total: 0, limit: 20}});
    const pending = control(world, 'button', '保存して有効にする').fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await pending;
    const withdraw = control(world, 'button', 'この登録を取り消す');
    assert.ok(withdraw);
    const withdrawing = withdraw.fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await withdrawing;
    assert.equal(world.calls.find((call) => call.name === 'webAppWithdrawFormat').args[1],
      'paypay_new');
  });

  test('fmt 113: an audit exception disables the unverified format', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const original = gas.context.appendAudit;
    gas.context.appendAudit = (entry) => {
      if (entry.type === 'FORMAT_REGISTER') throw new Error('audit failed after install');
      return original(entry);
    };
    let saved;
    try { saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]); }
    finally { gas.context.appendAudit = original; }
    assert.equal(saved.saved, true);
    assert.equal(saved.readback, 'UNCERTAIN');
    assert.equal(saved.formatId, answers.formatId);
    assert.equal(saved.disabled, true);
    const def = gas.call('loadFormatDefinitions', [{formatId: answers.formatId}])[0];
    const sheet = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.CARD_FORMAT_MASTER'));
    assert.equal(sheet.getRange(def._rowNumber, 4).getValue(), false);
    assert.equal(sheet.getRange(def._rowNumber, 24).getValue(), 'READBACK_UNCERTAIN');

    const retry = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    retry.answers.columns.amount = 'E'; retry.answers.columns.purpose = 'L';
    const retryPreview = gas.call('webAppPreviewFormat',
      ['C001', 'card', 'target', retry.answers]);
    const disable = gas.context.disableCardFormat_;
    gas.context.appendAudit = (entry) => {
      if (entry.type === 'FORMAT_REGISTER') throw new Error('audit failed after install');
      return original(entry);
    };
    gas.context.disableCardFormat_ = () => { throw new Error('disable failed'); };
    let failedDisable;
    try { failedDisable = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', retry.answers, retryPreview.previewHash]); }
    finally { gas.context.appendAudit = original; gas.context.disableCardFormat_ = disable; }
    assert.equal(failedDisable.readback, 'UNCERTAIN');
    assert.equal(failedDisable.disabled, false);
  });

  test('fmt 114: a readback read exception disables the unverified format', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const original = gas.context.readRowByNumber_;
    gas.context.readRowByNumber_ = () => { throw new Error('readback failed'); };
    let saved;
    try { saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]); }
    finally { gas.context.readRowByNumber_ = original; }
    assert.equal(saved.readback, 'UNCERTAIN');
    assert.equal(saved.disabled, true);
    assert.equal(gas.call('loadFormatDefinitions', [{formatId: answers.formatId}])[0].enabled, false);
  });

  test('fmt 115: a sibling listing exception keeps the verified format active', () => {
    const {answers, preview} = auVariantWithSiblings(['auカード__au202510']);
    const install = gas.context.installCardFormat;
    const open = gas.context.openReviews;
    let installed = false;
    gas.context.installCardFormat = function(...args) {
      const result = install(...args);
      installed = true;
      return result;
    };
    gas.context.openReviews = function(...args) {
      if (installed) throw new Error('siblings unavailable');
      return open(...args);
    };
    let saved;
    try { saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]); }
    finally { gas.context.installCardFormat = install; gas.context.openReviews = open; }
    assert.equal(saved.readback, 'OK');
    assert.equal(saved.siblingsError, true);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.siblings)), []);
    assert.equal(gas.call('loadFormatDefinitions', [{formatId: answers.formatId}])[0].enabled, true);
  });

  test('fmt 116: saved uncertainty actions and sibling warning follow the result', () => {
    const world = mountedFormatWorld();
    const saved = {saved: true, formatId: 'paypay_new', version: 1,
      readback: 'UNCERTAIN', disabled: true};
    world.ui.state.formatSaved = saved;
    world.ui.renderFormatPanel();
    assert.match(world.ids['format-body'].textContent, /安全のため無効にしました/);
    assert.equal(control(world, 'button', 'この登録を取り消す'), undefined);
    saved.disabled = false;
    world.ui.renderFormatPanel();
    assert.match(world.ids['format-body'].textContent, /無効にもできませんでした/);
    assert.ok(control(world, 'button', 'この登録を取り消す'));
    world.ui.state.formatSaved = {saved: true, formatId: 'paypay_new', readback: 'OK',
      after: {count: 1, total: 100}, siblings: [], siblingsError: true};
    world.ui.renderFormatPanel();
    assert.match(world.ids['format-body'].textContent,
      /同じフォルダのファイルを確かめられませんでした/);
  });

  test('fmt 108: blur does not replace an unchanged acknowledgement control', () => {
    const world = mountedFormatWorld();
    world.ui.state.formatAnswers.acknowledgements.amountChoice = false;
    world.ui.renderFormatPanel();
    const field = control(world, 'label', '形式 ID').querySelector('input');
    const currentCheck = control(world, 'label', '金額の列を確認した').querySelector('input');
    field.focus(); field.value = 'paypay_new_2'; field.fire('input');
    currentCheck.focus();
    assert.equal(world.document.activeElement, currentCheck);
    assert.ok(control(world, 'label', '金額の列を確認した').querySelector('input') === currentCheck);
    currentCheck.checked = true; currentCheck.fire('change');
    assert.equal(world.ui.state.formatAnswers.acknowledgements.amountChoice, true);
  });

  test('fmt 109: saved purpose correction cannot discard the withdrawal action', () => {
    const world = mountedFormatWorld();
    const state = world.ui.state;
    state.formatDiagnosis.customerSide = true;
    state.formatDiagnosis.nearest = [{formatId: 'base', formatName: '土台'}];
    state.formatDiagnosis.purposeGap = {kind: 'PURPOSE_COLUMN_ABSENT'};
    state.formatRegistrationOpen = true;
    state.formatSaved = {saved: true, formatId: 'paypay_new', readback: 'OK',
      after: {count: 1, total: 100}, siblings: []};
    world.ui.renderFormatPanel();
    const button = control(world, 'button', '顧客に修正を依頼する');
    assert.ok(!button || button.disabled);
    world.ui.returnFormatToCustomer();
    assert.ok(!world.calls.some((call) => call.name === 'webAppReturnFileToCustomer'));
    assert.ok(control(world, 'button', 'この登録を取り消す'));
  });

  test('fmt 110: a failed middle requeue leaves later files actionable', () => {
    const {answers, preview} = auVariantWithSiblings([
      'auカード__au202510', 'auカード__au202510']);
    assert.equal(gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]).readback, 'OK');
    for (const id of ['target', 's0', 's1']) seedWaiting(id, id);
    const original = gas.context.resolveFileReview;
    gas.context.resolveFileReview = (...args) => {
      if (args[0] === gas.call('openReviews', [{fileId: 's0'}])[0].reviewId)
        throw new Error('middle file failed');
      return original(...args);
    };
    let result;
    try { result = gas.call('webAppRequeueFormatFiles',
      ['C001', 'card', ['target', 's0', 's1']]); }
    finally { gas.context.resolveFileReview = original; }
    assert.deepEqual(JSON.parse(JSON.stringify(result.requeued.map((item) => item.fileId))),
      ['target', 's1']);
    assert.deepEqual(JSON.parse(JSON.stringify(result.skipped)),
      [{fileId: 's0', code: 'REQUEUE_FAILED'}]);
  });

  browserAsyncTest('fmt 111: requeue exception appears in panel and refreshes lists', async () => {
    const world = mountedFormatWorld({webAppRequeueFormatFiles: new Error('requeue failed'),
      webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], total: 0, limit: 20}});
    world.ui.state.formatSaved = {saved: true, formatId: 'paypay_new',
      readback: 'OK', after: {count: 1, total: 100}, siblings: []};
    world.ui.state.formatSelectedIds = ['target'];
    world.ui.renderFormatPanel();
    const pending = control(world, 'button', '取込待ちに戻す').fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await pending;
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(world.ids['format-body'].textContent.includes('requeue failed'),
      world.ids['format-body'].textContent);
    assert.ok(world.calls.some((call) => call.name === 'webAppListFolder'));
    assert.ok(world.calls.some((call) => call.name === 'webAppListReviews'));
  });

  browserAsyncTest('fmt 112: rejected format calls restore the import action', async () => {
    const rejected = {ok: false, code: 'NOT_FORMAT_UNKNOWN'};
    const replies = {webAppPreviewFormat: rejected, webAppSaveFormat: rejected,
      webAppReturnFileToCustomer: rejected, webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], total: 0, limit: 20}};
    for (const operation of ['previewFormat', 'saveFormat', 'returnFormatToCustomer']) {
      const world = mountedFormatWorld(replies);
      world.ui.state.customers = [{customerId: 'C001', customerName: '顧客一', canImport: true}];
      if (operation === 'returnFormatToCustomer') {
        world.ui.state.formatDiagnosis.purposeGap = {kind: 'PURPOSE_COLUMN_ABSENT'};
      }
      const pending = world.ui[operation]();
      if (operation !== 'previewFormat') world.ids['confirm-submit'].fire('click');
      await pending;
      assert.equal(world.ids['import-button'].disabled, false, operation);
      assert.equal(world.ui.state.formatBusy, false, operation);
    }
  });

  test('fmt 117: a missing preview hash stops before reading or writing', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const master = gas.stubs.getSpreadsheet('master');
    const formats = master.getSheetByName(gas.evaluate('CONFIG.SHEET_NAMES.CARD_FORMAT_MASTER'));
    const audit = master.getSheetByName(gas.evaluate('CONFIG.SHEET_NAMES.AUDIT_LOG'));
    const original = gas.context.readFile;
    let reads = 0;
    gas.context.readFile = (...args) => { reads += 1; return original(...args); };
    try {
      for (const hash of [undefined, null, '']) {
        const before = [formats.getLastRow(), audit.getLastRow()];
        const result = gas.call('webAppSaveFormat', ['C001', 'card', 'target', answers, hash]);
        assert.deepEqual(JSON.parse(JSON.stringify(result)),
          {saved: false, code: 'PREVIEW_HASH_MISSING'});
        assert.deepEqual([formats.getLastRow(), audit.getLastRow()], before);
        assert.equal(reads, 0);
      }
    } finally { gas.context.readFile = original; }
  });

  test('fmt 118: null and absent answer keys have the same hash and save', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    answers.baseFormatId = null; answers.columns.amountFallback = null;
    const withNull = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const absent = JSON.parse(JSON.stringify(answers));
    delete absent.baseFormatId; delete absent.columns.amountFallback;
    const withoutNull = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', absent]);
    assert.equal(withNull.previewHash, withoutNull.previewHash);
    assert.deepEqual(JSON.parse(JSON.stringify(withoutNull.blocking)), []);
    const saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', absent, withoutNull.previewHash]);
    assert.equal(saved.readback, 'OK', JSON.stringify(saved));
  });

  test('fmt 124: acknowledgement key order is stable in hash and stored metadata', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    answers.acknowledgements = {customerSide: true, amountChoice: true};
    const canonical = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const reversedAnswers = JSON.parse(JSON.stringify(answers));
    reversedAnswers.acknowledgements = {amountChoice: true, customerSide: true};
    const reversed = gas.call('webAppPreviewFormat',
      ['C001', 'card', 'target', reversedAnswers]);
    assert.equal(reversed.previewHash, canonical.previewHash);

    const saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', reversedAnswers, canonical.previewHash]);
    assert.equal(saved.readback, 'OK', JSON.stringify(saved));
    const definition = defs().find((item) => item.formatId === answers.formatId);
    const formats = gas.stubs.getSpreadsheet('master').getSheetByName(
      gas.evaluate('CONFIG.SHEET_NAMES.CARD_FORMAT_MASTER'));
    const record = JSON.parse(formats.getRange(definition._rowNumber, 28).getValue());
    assert.deepEqual(JSON.parse(JSON.stringify(record.acknowledgements)),
      {customerSide: true, amountChoice: true});
    assert.deepEqual(Object.keys(record.acknowledgements), ['customerSide', 'amountChoice']);
  });

  test('fmt 125: acknowledgements normalize unknown keys and non-true values', () => {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const previewWith = (acknowledgements, omitted = false) => {
      const candidate = JSON.parse(JSON.stringify(answers));
      if (omitted) delete candidate.acknowledgements;
      else candidate.acknowledgements = acknowledgements;
      return {answers: candidate,
        preview: gas.call('webAppPreviewFormat', ['C001', 'card', 'target', candidate])};
    };
    const pairs = [
      ['(a)', previewWith({customerSide: true, amountChoice: true, note: 'x'}),
        previewWith({customerSide: true, amountChoice: true})],
      ['(b)', previewWith({customerSide: 'true', amountChoice: 1}),
        previewWith({customerSide: false, amountChoice: false})],
      ['(c)', previewWith(undefined, true),
        previewWith({customerSide: false, amountChoice: false})]
    ];
    const mismatches = [];
    const codes = (result) => result.blocking.map((item) => item.code).sort();
    for (const [label, left, right] of pairs) {
      if (left.preview.previewHash !== right.preview.previewHash)
        mismatches.push(label + ': previewHash');
      if (JSON.stringify(codes(left.preview)) !== JSON.stringify(codes(right.preview)))
        mismatches.push(label + ': blocking codes');
    }

    const saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', pairs[0][1].answers, pairs[0][1].preview.previewHash]);
    if (saved.readback !== 'OK') mismatches.push('saved readback: ' + saved.readback);
    if (saved.readback === 'OK') {
      const definition = defs().find((item) => item.formatId === answers.formatId);
      const formats = gas.stubs.getSpreadsheet('master').getSheetByName(
        gas.evaluate('CONFIG.SHEET_NAMES.CARD_FORMAT_MASTER'));
      const record = JSON.parse(formats.getRange(definition._rowNumber, 28).getValue());
      const keys = Object.keys(record.acknowledgements).sort();
      if (JSON.stringify(keys) !== JSON.stringify(['amountChoice', 'customerSide']))
        mismatches.push('stored acknowledgement keys: ' + keys.join(','));
    }
    assert.deepEqual(mismatches, []);
  });

  test('fmt 126: a review file name opens the source file in Drive in a new tab', () => {
    const world = browserWorld();
    const {state} = world.ui;
    state.customers = [{customerId: 'C001', customerName: '顧客一', canImport: true}];
    state.selectedCustomerId = 'C001';
    state.reviews = [
      {reviewId: 'r1', fileId: '1AbC_x-9', fileName: 'meisai202506(1).xlsx',
        merchantOriginal: '店A', sourceRow: 26},
      {reviewId: 'r2', fileId: '', fileName: '', merchantOriginal: '店B', sourceRow: 3}];
    state.partnerTotal = 2;
    world.ui.renderSelection();
    const cells = world.root.querySelectorAll('.review-file');
    assert.equal(cells.length, 2);
    const link = cells[0].querySelector('a');
    assert.ok(link, 'file name with an ID must be a link');
    assert.equal(link.href, 'https://drive.google.com/file/d/1AbC_x-9/view');
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.equal(link.textContent, 'meisai202506(1).xlsx');
    assert.equal(cells[1].querySelector('a'), null);
    assert.equal(cells[1].textContent, '（ファイル名不明）');
  });

  test('fmt 127: a folder file name opens the file in Drive in a new tab', () => {
    const world = browserWorld();
    const {state} = world.ui;
    state.customers = [{customerId: 'C001', customerName: '顧客一', canImport: true}];
    state.selectedCustomerId = 'C001';
    state.selectedFolderId = 'card';
    state.files = [
      {fileId: 'F_1', fileName: 'PAYPAY detail202502(1606).xlsx', lastUpdated: '2025-03-01T00:00:00Z',
        size: 1024, stateLabel: '取込可能', importable: true},
      {fileId: 'F_2', fileName: 'unknown.xlsx', lastUpdated: '2025-03-01T00:00:00Z',
        size: 1024, stateLabel: '要確認', importable: false, formatReviewId: 'RV1'}];
    world.ui.renderSelection();
    const cells = world.ids['file-list'].querySelectorAll('.file-name');
    assert.equal(cells.length, 2);
    const link = cells[0].querySelector('a');
    assert.ok(link, 'file name with an ID must be a link');
    assert.equal(link.href, 'https://drive.google.com/file/d/F_1/view');
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.equal(link.textContent, 'PAYPAY detail202502(1606).xlsx');
    assert.equal(cells[1].querySelector('a').href, 'https://drive.google.com/file/d/F_2/view');
    assert.ok(world.ids['file-list'].querySelectorAll('button')
      .some((node) => node.textContent === '形式を確認'), 'format button must remain');
  });

  browserAsyncTest('fmt 119: the browser sends a null-free copy and handles a missing hash', async () => {
    const world = mountedFormatWorld({webAppPreviewFormat: {ok: true, previewHash: 'new-hash',
      blocking: [], warnings: [], extraction: {count: 1, total: 100, rows: [], excluded: [],
        category: {category: 1}, billing: {}, year: {}}, amountComparison: []},
      webAppSaveFormat: {saved: false, code: 'PREVIEW_HASH_MISSING'}});
    const state = world.ui.state;
    state.formatDiagnosis.proposal.amountCandidates = [{column: 'C', header: '金額'}];
    state.formatAnswers.acknowledgements.amountChoice = false;
    state.formatAnswers.acknowledgements.optional = null;
    state.formatAnswers.optional = {empty: '', zero: 0, nested: {missing: undefined,
      blank: null, list: [{missing: null, flag: false}]}};
    state.formatHash = null; state.formatPreview = null;
    world.ui.renderFormatPanel();
    const checkCopy = (value) => {
      assert.ok(value && typeof value === 'object');
      for (const child of Object.values(value)) {
        assert.notEqual(child, null);
        assert.notEqual(child, undefined);
        if (child && typeof child === 'object') checkCopy(child);
      }
    };
    await world.ui.previewFormat();
    const previewCall = world.calls.find((call) => call.name === 'webAppPreviewFormat');
    checkCopy(previewCall.args[3]);
    assert.equal(previewCall.args[3].acknowledgements.amountChoice, false);
    assert.equal(previewCall.args[3].optional.zero, 0);
    assert.equal(previewCall.args[3].optional.empty, '');
    assert.equal(state.formatAnswers.baseFormatId, null);
    assert.equal(state.formatAnswers.columns.amountFallback, null);
    assert.equal(state.formatAnswers.optional.nested.blank, null);
    const pending = world.ui.saveFormat();
    world.ids['confirm-submit'].fire('click');
    await pending;
    const saveCall = world.calls.find((call) => call.name === 'webAppSaveFormat');
    assert.ok(saveCall);
    checkCopy(saveCall.args[3]);
    assert.notEqual(saveCall.args[3], state.formatAnswers);
    assert.equal(saveCall.args[3].acknowledgements.amountChoice, false);
    assert.equal(saveCall.args[3].optional.zero, 0);
    assert.equal(saveCall.args[3].optional.empty, '');
    assert.equal(state.formatAnswers.baseFormatId, null);
    assert.ok(world.ids['format-body'].textContent.includes(
      '保存に要る試し読みの結果がサーバーに届きませんでした。何も保存していません。'));
    assert.equal(state.formatHash, null);
    assert.equal(control(world, 'button', '保存して有効にする').disabled, true);
  });

  function paypayWithBlankTail() {
    const {answers} = answersFor('ペイペイカード__PAYPAY_detail202502(0000)');
    answers.columns.amount = 'E'; answers.columns.purpose = 'L';
    const before = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    replaceFixtureFile('ペイペイカード__PAYPAY_detail202502(0000)', 'target', (rows) => {
      rows.push(...Array.from({length: 7}, () => []),
        ...Array.from({length: 7}, () => Array(12).fill('')),
        ...Array.from({length: 6}, () => Array(12).fill(null)));
    });
    return {answers, before};
  }

  test('fmt 120: blank excluded rows stay out of warnings but a nonblank row remains', () => {
    const {answers, before} = paypayWithBlankTail();
    const blank = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(blank.extraction.excludedBlank, 20);
    assert.deepEqual(JSON.parse(JSON.stringify(blank.extraction.excluded)),
      JSON.parse(JSON.stringify(before.extraction.excluded)));
    assert.deepEqual(JSON.parse(JSON.stringify(blank.warnings)),
      JSON.parse(JSON.stringify(before.warnings)));
    assert.ok(!blank.warnings.some((item) => item.code === 'EXCLUDED_ROWS'));
    replaceFixtureFile('ペイペイカード__PAYPAY_detail202502(0000)', 'target', (rows) => {
      const nonblank = Array(12).fill('');
      nonblank[answers.columns.merchant.charCodeAt(0) - 65] = '店名だけ';
      rows.splice(answers.dataStartRow + 1, 0, nonblank);
      rows.push(...Array.from({length: 7}, () => []),
        ...Array.from({length: 7}, () => Array(12).fill('')),
        ...Array.from({length: 6}, () => Array(12).fill(null)));
    });
    const mixed = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    assert.equal(mixed.extraction.excludedBlank, 20);
    assert.equal(mixed.extraction.excluded.length, 1);
    assert.ok(mixed.extraction.excluded[0].cells.includes('店名だけ'));
    assert.equal(mixed.warnings.find((item) => item.code === 'EXCLUDED_ROWS').detail, 1);
  });

  test('fmt 121: blank rows remain in the readback comparison', () => {
    const {answers} = paypayWithBlankTail();
    const preview = gas.call('webAppPreviewFormat', ['C001', 'card', 'target', answers]);
    const context = gas.call('webAppFormatContext_',
      ['C001', 'card', 'target', '形式試し読み']);
    const extracted = gas.call('formatPreview_', [context, answers]).extracted;
    assert.equal(extracted.allExcluded.filter((item) =>
      item.sourceRow >= answers.dataStartRow && item.cells.every((cell) => cell === '')).length, 20);
    const saved = gas.call('webAppSaveFormat',
      ['C001', 'card', 'target', answers, preview.previewHash]);
    assert.equal(saved.readback, 'OK', JSON.stringify(saved));
    const extraction = {count: 0, total: 0, category: {category: 1}};
    const first = gas.call('formatExtractionSignature_', [extraction, [],
      [{sourceRow: 30, ruleId: '_dateAmountEmpty', cells: []}]]);
    const second = gas.call('formatExtractionSignature_', [extraction, [],
      [{sourceRow: 30, ruleId: '_dateAmountEmpty', cells: []},
        {sourceRow: 31, ruleId: '_dateAmountEmpty', cells: []}]]);
    assert.notEqual(first, second);
  });

  function proposalSheet(width) {
    const header = Array(width).fill('');
    Object.assign(header, {0: '利用日', 1: '店名', 2: '利用金額', 3: '使用用途'});
    header[width - 1] = '補助';
    const detail = Array(width).fill('');
    Object.assign(detail, {0: '2025/02/01', 1: '店', 2: 100, 3: '経費'});
    detail[width - 1] = '値';
    return {name: '明細', rows: [header, detail]};
  }

  test('fmt 122: proposed IDs replace the base width suffix and reserve disabled IDs', () => {
    setup();
    const cases = [
      ['paypay_family', 12, [], 'paypay_family_x12'],
      ['rakuten_x11', 11, [], 'rakuten_x11_2'],
      ['aeon_x9', 8, [{formatId: 'aeon_x8', valid: false}], 'aeon_x8_2'],
      ['paypay_family_x12_2', 13, [], 'paypay_family_x13'],
      ['amex_6', 7, [], 'amex_6_x7']
    ];
    for (const [baseId, width, extra, expected] of cases) {
      const base = {formatId: baseId, formatName: '土台', headerRow: 1, dataStartRow: 2};
      const definitions = [{formatId: baseId}, ...extra];
      const proposal = gas.call('formatProposal_',
        [proposalSheet(width), 'xlsx', 'カード', base, null, definitions]);
      assert.equal(proposal.formatId, expected, baseId);
    }
  });

  test('fmt 123: proposed names replace parentheses, avoid duplicates, and fit', () => {
    setup();
    const paypay = unknown('ペイペイカード__PAYPAY_detail202502(0000)');
    const reference = unknown('ペイペイカード__detail202503(0000)');
    const base = gas.call('pinFormatVersion', ['paypay_family', 1]);
    const named = gas.call('formatProposal_', [paypay.sheets[0], 'xlsx', 'ペイペイカード',
      base, reference.sheets[0], defs()]);
    assert.equal(named.formatName, 'PayPayカード系Excel（12列・用途L）');
    const name = named.formatName;
    const duplicate = [base, {formatId: 'other', formatName: name, valid: false}];
    const second = gas.call('formatProposal_', [paypay.sheets[0], 'xlsx', 'ペイペイカード',
      base, reference.sheets[0], duplicate]);
    assert.equal(second.formatName, 'PayPayカード系Excel（12列・用途L・その2）');
    duplicate.push({formatId: 'another', formatName: second.formatName});
    const third = gas.call('formatProposal_', [paypay.sheets[0], 'xlsx', 'ペイペイカード',
      base, reference.sheets[0], duplicate]);
    assert.equal(third.formatName, 'PayPayカード系Excel（12列・用途L・その3）');
    const enaviSlug = fs.readdirSync(path.join(fixtureRoot, 'unknown-formats'))
      .find((file) => file.includes('enavi202509')).slice(0, -5);
    const enavi = unknown(enaviSlug);
    const rakuten = gas.call('pinFormatVersion', ['rakuten_x11', 1]);
    const rakutenProposal = gas.call('formatProposal_', [enavi.sheets[0], 'xlsx', '楽天カード',
      rakuten, null, defs()]);
    assert.equal(rakutenProposal.columns.purpose.column, null);
    assert.equal(rakutenProposal.formatName, '楽天カード系Excel（11列）');
    const noPurpose = proposalSheet(7);
    noPurpose.rows[0][3] = 'メモ';
    const blankNoPurpose = gas.call('formatProposal_', [noPurpose, 'xlsx', 'カード',
      null, null, []]);
    assert.equal(blankNoPurpose.formatName, 'カード Excel（7列）');
    const plain = {...base, formatName: '括弧なし'};
    assert.equal(gas.call('formatProposal_', [proposalSheet(7), 'xlsx', 'カード',
      plain, null, []]).formatName, '括弧なし（7列・用途D）');
    const long = {...base, formatName: '長'.repeat(65) + '（古い括弧）'};
    const shortened = gas.call('formatProposal_', [proposalSheet(7), 'xlsx', 'カード',
      long, null, []]).formatName;
    assert.ok(shortened.length <= 60, shortened);
    assert.ok(shortened.endsWith('（7列・用途D）'), shortened);
  });

  test('fmt 72: editing an answer clears the preview hash', () => {
    assert.equal(clientEval("(state.formatPreview={previewHash:'old'},state.formatHash='old',invalidateFormatPreview(),state.formatHash)"), null);
  });

  test('fmt 73: customer correction precedes registration for purpose gaps', () => {
    assert.deepEqual(clientEval('formatActionOrder(true)'),
      ['RETURN_TO_CUSTOMER', 'REGISTER_FORMAT']);
  });

  test('fmt 51: menu choices remain unchanged', () => {
    setup();
    assert.deepEqual(JSON.parse(JSON.stringify(gas.call('availableFileResolveOperations',
      ['FORMAT_UNKNOWN']))), ['REGISTER_FORMAT', 'CANCEL_FILE', 'RETURN_TO_CUSTOMER']);
    assert.equal(gas.evaluate("MENU_RESOLVE_OPERATIONS_.RETURN_TO_CUSTOMER"), undefined);
  });

  function kw2Row(type = 'DATE', id = 'other1', options) {
    return {reviewId: id, reviewType: type, typeLabel: type === 'DATE' ? '日付' : type,
      scope: type === 'FORMAT_UNKNOWN' ? 'FILE' : 'TRANSACTION', fileId: 'source1',
      fileName: '<img src=x>.csv', sourceRow: 3, usageDate: '2026-01-05', amount: 100,
      merchantOriginal: '<script>店</script>', purpose: '仕入れ', originalDate: '日付不明',
      originalAmount: '金額不明', problem: null,
      options: options || [{code: 'FIX_DATE_AMOUNT', label: '日付・金額を修正して確定する', enabled: true},
        {code: 'EXCLUDE', label: '対象外にする', enabled: false, disabledReason: '取込済み'}]};
  }
  function kw2World(rows = [kw2Row()], responses = {}) {
    const world = browserWorld(Object.assign({
      webAppListReviews: (customerId) => customerId === 'C001' ?
        {reviews: [], partnerTotal: 0, otherReviews: rows, otherTotal: rows.length} : {reviews: []},
      webAppListFolder: {kind: 'FILES', files: []}, webAppPartnerNames: {active: [], retired: []}
    }, responses));
    Object.assign(world.ui.state, {customers: [{customerId: 'C001', customerName: '顧客一', canImport: true}],
      selectedCustomerId: 'C001', selectedFolderId: 'card1', otherReviews: rows, otherTotal: rows.length,
      unsupportedCounts: {integrity: 0, fileChanged: 0},
      lastCompletedDestinationSpreadsheetId: 'clone1', finalReviewedFor: 'clone1'});
    world.ui.renderSelection();
    return world;
  }
  function kw2Control(world, name) { return world.root.querySelector('.' + name); }
  function kw2Select(world, code = 'FIX_DATE_AMOUNT', date = '2026-01-05', amount = '') {
    const select = kw2Control(world, 'other-op'); assert.ok(select, 'operation selector');
    select.value = code; select.fire('change');
    for (const [name, value] of [['other-date', date], ['other-amount', amount]]) {
      const input = kw2Control(world, name);
      if (input) { input.value = value; input.fire('input'); }
    }
  }
  function kw2Success(extra = {}) {
    return Object.assign({ok: true, resolved: 1, committed: 1, code: 'FIX_DATE_AMOUNT',
      typeLabel: '日付', label: '日付・金額を修正して確定する', fileName: '<img src=x>.csv',
      unmetTexts: [], completedFiles: [], rewound: false, errors: [], notAttempted: 0}, extra);
  }
  async function kw2Flush() { await new Promise((resolve) => setImmediate(resolve)); }
  function kw2RefreshCheck(world) {
    assert.equal(world.ui.state.resolveBusy, false);
    assert.equal(world.ui.state.finalReviewedFor, null);
    for (const name of ['webAppListReviews', 'webAppListFolder'])
      assert.equal(world.calls.filter((c) => c.name === name).length, 1, name);
  }

  test('kw2 20: banner and other rows show scope details disabled reasons and overflow safely', () => {
    const empty = kw2World([]);
    assert.ok(empty.ids['other-review-section']);
    assert.equal(empty.ids['other-review-section'].hidden, true);
    assert.equal(empty.ids['other-reviews'].textContent, '');
    const world = kw2World([kw2Row(), kw2Row('FORMAT_UNKNOWN', 'format', [
      {code: 'CANCEL_FILE', label: '取消し', enabled: true}])]);
    world.ui.state.otherTotal = 4; world.ui.state.unsupportedCounts = {integrity: 1, fileChanged: 2};
    world.ui.renderSelection();
    assert.equal(world.ids['other-review-section'].hidden, false);
    assert.equal(world.ids['other-reviews'].textContent,
      'その他の要確認が 4 件あります（いちばん下の「その他の要確認」で確定します）。' +
      '整合性 1 件・ファイル変更 2 件は画面から確定できません（管理者へ連絡してください）。');
    const table = world.ids['other-review-list'];
    assert.deepEqual(table.querySelectorAll('th').map((n) => n.textContent), ['', '種類', '内容', '元ファイル', '行', '操作']);
    assert.ok(table.querySelectorAll('tr').some((n) => n.dataset.reviewId === 'other1'));
    assert.match(table.textContent, /明細の利用日: 日付不明/);
    assert.match(table.textContent, /仕入れ/); assert.match(table.textContent, /形式を確認/);
    assert.equal(table.querySelector('a').href, 'https://drive.google.com/file/d/source1/view');
    assert.equal(table.querySelector('a').rel, 'noopener noreferrer');
    assert.ok(table.querySelectorAll('option').some((o) => o.disabled && o.textContent.includes('取込済み')));
    assert.equal(world.ids['other-review-more'].textContent, '他 2 件（表示分を片付けると出てきます）');
    assert.equal(table.querySelectorAll('img').length, 0);
  });

  browserAsyncTest('kw2 21: selection and corrections persist and all busy states disable controls', async () => {
    const row = kw2Row(), world = kw2World([row]);
    assert.equal(kw2Control(world, 'other-submit').disabled, true);
    kw2Select(world, 'EXCLUDE'); assert.equal(kw2Control(world, 'other-submit').disabled, true);
    assert.equal(kw2Control(world, 'other-date'), null);
    kw2Select(world, 'FIX_DATE_AMOUNT', '2026-01-09', '200');
    world.ui.renderSelection();
    assert.equal(kw2Control(world, 'other-date').value, '2026-01-09');
    assert.equal(kw2Control(world, 'other-amount').value, '200');
    assert.equal(kw2Control(world, 'other-submit').disabled, false);
    for (const busy of ['resolveBusy', 'importBusy', 'formatBusy']) {
      world.ui.state[busy] = true; world.ui.renderSelection();
      for (const name of ['other-op', 'other-date', 'other-amount', 'other-submit'])
        assert.equal(kw2Control(world, name).disabled, true, busy + ' ' + name);
      world.ui.state[busy] = false;
    }
    world.ui.state.otherInputs.set('removed', {code: 'EXCLUDE'});
    await world.ui.loadReviews('C001', 0, world.ui.state.viewGeneration);
    assert.equal(world.ui.state.otherInputs.has('removed'), false);
    assert.equal(world.ui.state.otherInputs.get(row.reviewId).correctedAmount, '200');
    await world.ui.chooseCustomer('C002');
    assert.equal(world.ui.state.otherInputs.size, 0);
    assert.equal(world.ui.state.otherTotal, 0);
  });

  browserAsyncTest('kw2 22: confirmation gates one RPC and successful operation refreshes both lists', async () => {
    const row = kw2Row(), world = kw2World([row], {webAppResolveOtherReview: {defer: true}});
    kw2Select(world, 'FIX_DATE_AMOUNT', '');
    await kw2Control(world, 'other-submit').fire('click')[0];
    assert.equal(world.ids.notice.textContent, '利用日を入力してください。');
    assert.match(world.ids.notice.className, /warning/); assert.equal(world.calls.length, 0);
    kw2Select(world, 'FIX_DATE_AMOUNT', '2026-01-05', '120');
    const canceled = kw2Control(world, 'other-submit').fire('click')[0];
    assert.equal(world.calls.length, 0); assert.equal(world.ids['confirm-dialog'].open, true);
    assert.match(world.ids['confirm-intro'].textContent, /入力した値だけ/);
    world.ids['confirm-cancel'].fire('click'); await canceled;
    assert.equal(world.calls.length, 0);
    const pending = kw2Control(world, 'other-submit').fire('click')[0];
    world.ids['confirm-submit'].fire('click'); await kw2Flush();
    assert.equal(world.ui.state.resolveBusy, true);
    assert.deepEqual(JSON.parse(JSON.stringify(world.calls)), [{name: 'webAppResolveOtherReview',
      args: ['C001', row.reviewId, 'FIX_DATE_AMOUNT', {correctedDate: '2026-01-05', correctedAmount: '120'}]}]);
    world.pending.shift().reply(kw2Success()); await pending; await kw2Flush();
    assert.equal(world.ids.notice.textContent, '「日付」の要確認を確定しました（日付・金額を修正して確定する）。取引を確定しました。');
    assert.match(world.ids.notice.className, /success/); kw2RefreshCheck(world);
    assert.equal(world.ui.state.otherInputs.has(row.reviewId), false);
  });

  browserAsyncTest('kw2 23: failure notices and exceptions always clear busy state and refresh', async () => {
    const messages = {
      REVIEW_NOT_FOUND: 'この要確認は見つかりませんでした。他の担当者が確定したか、取り消された可能性があります。画面を再読み込みしてください。',
      ALREADY_SETTLED: 'この要確認はすでに確定済みです。画面を再読み込みしてください。',
      REVIEW_CUSTOMER_MISMATCH: 'この要確認は選択中の顧客のものではありません。画面を再読み込みしてからやり直してください。',
      NOT_SUPPORTED: 'この要確認は画面から確定できません。管理者へ連絡してください。',
      TRANSACTION_MISSING: 'この要確認の取引を取引ログで特定できません。管理者へ連絡してください。',
      OPERATION_NOT_OFFERED: 'この操作はこの要確認では選べません。画面を再読み込みしてください。',
      OPERATION_DISABLED: 'この操作は選べません（理由）。', DATE_REQUIRED: '利用日を入力してください。',
      AMOUNT_REQUIRED: '金額を入力してください。',
      INVALID_DATE: '利用日の形が正しくありません（例: 2026-01-05。2000 年以降、今日から 1 年先まで）。',
      INVALID_AMOUNT: '金額は整数で入力してください（1 億円未満）。',
      UNKNOWN: '処理に失敗しました。管理者へ連絡してください。'
    };
    const cases = Object.entries(messages).map(([code, text]) => [{ok: false, code, message: '（理由）'}, text, 'warning']);
    cases.push([kw2Success({errors: [{message: '理由を残せませんでした'}]}), '理由を残せませんでした', 'warning'],
      [kw2Success({resolved: 0, errors: [{message: 'リース中'}]}), 'この要確認は確定できませんでした。', 'warning'],
      [kw2Success({resolved: 0, notAttempted: 1}), '時間が足りず確定しませんでした。もう一度押してください。', 'warning'],
      [kw2Success({resolved: 0}), messages.UNKNOWN, 'warning'], [new Error('通信失敗'), '通信失敗', 'error']);
    for (const [reply, text, kind] of cases) {
      const world = kw2World([kw2Row()], {webAppResolveOtherReview: reply});
      kw2Select(world); const pending = kw2Control(world, 'other-submit').fire('click')[0];
      world.ids['confirm-submit'].fire('click'); await pending; await kw2Flush();
      assert.ok(world.ids.notice.textContent.includes(text), world.ids.notice.textContent + ' expected ' + text);
      assert.ok(world.ids.notice.className.includes(kind)); kw2RefreshCheck(world);
      if (reply.errors && reply.errors.length) assert.equal(world.ids.notice.querySelectorAll('li').length, reply.errors.length);
    }
  });

  browserAsyncTest('kw2 24: partner exclusion removes only its selection and inputs on success', async () => {
    for (const success of [true, false]) {
      const rows = ['p1', 'p2', 'p3'].map((id, i) => ({reviewId: id, fileId: 'file', fileName: '明細.csv',
        sourceRow: i + 2, merchantOriginal: '店' + i, usageDate: '2026-01-05', amount: 100,
        candidates: [], exclude: {enabled: i !== 2, disabledReason: i === 2 ? '押せません' : null}}));
      const world = kw2World([], {webAppResolveOtherReview: success ? kw2Success({code: 'EXCLUDE'}) : {ok: false, code: 'ALREADY_SETTLED'},
        webAppListReviews: {reviews: rows, partnerTotal: 3}});
      Object.assign(world.ui.state, {reviews: rows, partnerTotal: 3, lastSelectedReviewId: 'p1'});
      rows.slice(0, 2).forEach((r) => { world.ui.state.selectedReviewIds.add(r.reviewId); world.ui.state.partnerInputs.set(r.reviewId, r.reviewId); });
      world.ui.renderSelection();
      const buttons = world.root.querySelectorAll('.partner-exclude');
      assert.equal(buttons.length, 3); assert.equal(buttons[2].disabled, true); assert.equal(buttons[2].title, '押せません');
      const pending = buttons[0].fire('click')[0];
      assert.equal(world.ids['confirm-title'].textContent, '対象外にする');
      assert.match(world.ids['confirm-intro'].textContent, /「店0」.*明細.csv 2 行目）を対象外にします。/);
      world.ids['confirm-submit'].fire('click'); await pending; await kw2Flush();
      const rpc = world.calls.filter((c) => c.name === 'webAppResolveOtherReview');
      assert.deepEqual(JSON.parse(JSON.stringify(rpc)), [{name: 'webAppResolveOtherReview', args: ['C001', 'p1', 'EXCLUDE', {}]}]);
      assert.equal(world.ui.state.selectedReviewIds.has('p1'), !success);
      assert.equal(world.ui.state.partnerInputs.has('p1'), !success);
      assert.equal(world.ui.state.selectedReviewIds.has('p2'), true);
      assert.equal(world.ui.state.partnerInputs.get('p2'), 'p2');
      assert.equal(world.ui.state.lastSelectedReviewId, success ? null : 'p1');
      world.ui.state.reviewFilter = '該当しない店'; world.ui.renderSelection();
      assert.equal(world.ids['review-table'].querySelector('td').colSpan, 11);
      kw2RefreshCheck(world);
    }
  });

  browserAsyncTest('kw2 25: untrusted review text stays literal in rows confirmation and notices', async () => {
    const payload = '<img src=x onerror=alert(1)>';
    const value = (name) => name + payload;
    const row = kw2Row();
    for (const key of ['typeLabel', 'fileName', 'merchantOriginal', 'purpose', 'originalDate'])
      row[key] = value(key);
    row.options[0].label = value('label');
    row.options[1].disabledReason = value('disabledReason');
    const reply = kw2Success({typeLabel: row.typeLabel, label: row.options[0].label,
      fileName: row.fileName, completedFiles: [{stateLabel: value('stateLabel')}],
      errors: [{message: value('error')}]});
    const world = kw2World([row], {webAppResolveOtherReview: reply});
    const table = world.ids['other-review-list'];
    for (const key of ['typeLabel', 'fileName', 'merchantOriginal', 'purpose', 'originalDate', 'label', 'disabledReason'])
      assert.ok(table.textContent.includes(value(key)), key);
    const noImages = () => assert.equal(world.root.querySelectorAll('img').length, 0);
    noImages();
    kw2Select(world);
    const pending = kw2Control(world, 'other-submit').fire('click')[0];
    assert.equal(world.ids['confirm-title'].textContent, value('label'));
    for (const key of ['typeLabel', 'fileName', 'merchantOriginal'])
      assert.ok(world.ids['confirm-intro'].textContent.includes(value(key)), key);
    noImages();
    world.ids['confirm-submit'].fire('click');
    await pending;
    await kw2Flush();
    for (const key of ['typeLabel', 'label', 'fileName', 'stateLabel', 'error'])
      assert.ok(world.ids.notice.textContent.includes(value(key)), key);
    noImages();

    const partner = {reviewId: 'partner', fileId: 'file', fileName: value('fileName'),
      merchantOriginal: value('merchantOriginal'), sourceRow: 2, usageDate: '2026-01-05',
      amount: 100, candidates: [], exclude: {enabled: false, disabledReason: value('disabledReason')}};
    const partnerWorld = kw2World([], {webAppResolveOtherReview: kw2Success({code: 'EXCLUDE',
      typeLabel: value('typeLabel'), label: value('label')})});
    Object.assign(partnerWorld.ui.state, {reviews: [partner], partnerTotal: 1});
    partnerWorld.ui.renderSelection();
    for (const key of ['fileName', 'merchantOriginal'])
      assert.ok(partnerWorld.ids['review-table'].textContent.includes(value(key)), key);
    assert.equal(kw2Control(partnerWorld, 'partner-exclude').title, value('disabledReason'));
    assert.equal(kw2Control(partnerWorld, 'partner-exclude').disabled, true);
    partner.exclude.enabled = true;
    partnerWorld.ui.renderSelection();
    const partnerPending = kw2Control(partnerWorld, 'partner-exclude').fire('click')[0];
    for (const key of ['fileName', 'merchantOriginal'])
      assert.ok(partnerWorld.ids['confirm-intro'].textContent.includes(value(key)), key);
    assert.equal(partnerWorld.root.querySelectorAll('img').length, 0);
    partnerWorld.ids['confirm-submit'].fire('click');
    await partnerPending;
    await kw2Flush();
    for (const key of ['typeLabel', 'label'])
      assert.ok(partnerWorld.ids.notice.textContent.includes(value(key)), key);
    assert.equal(partnerWorld.root.querySelectorAll('img').length, 0);
  });

  test('kw2 26: customer fix review return reasons have explicit labels and unknown fallback', () => {
    assert.deepEqual(clientEval("['COUNT_TOTAL_MISMATCH','INPUT_LIMIT','NEW_REASON'].map(function(reason) { return customerFixReasonLines({source:'REVIEW_RETURN',returnReason:reason}); })"),
      [['件数・合計が明細と合わないため、顧客に確認を依頼しました'],
        ['ファイルが大きすぎるため、顧客に分割を依頼しました'], ['NEW_REASON']]);
  });

  browserAsyncTest('kw2 31: failure keeps typed inputs, AMOUNT needs an amount, other operations send no corrections', async () => {
    // 失敗したら打った値を残す ── 押し直すときに打ち直させない。
    const row = kw2Row();
    const world = kw2World([row], {webAppResolveOtherReview: {ok: false, code: 'ALREADY_SETTLED'}});
    kw2Select(world, 'FIX_DATE_AMOUNT', '2026-01-07', '300');
    const pending = kw2Control(world, 'other-submit').fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await pending;
    await kw2Flush();
    assert.deepEqual(JSON.parse(JSON.stringify(world.ui.state.otherInputs.get(row.reviewId))),
      {code: 'FIX_DATE_AMOUNT', correctedDate: '2026-01-07', correctedAmount: '300'});

    const amountWorld = kw2World([kw2Row('AMOUNT', 'amount1')]);
    kw2Select(amountWorld, 'FIX_DATE_AMOUNT', '2026-01-07', '');
    await kw2Control(amountWorld, 'other-submit').fire('click')[0];
    assert.equal(amountWorld.ids.notice.textContent, '金額を入力してください。');
    assert.equal(amountWorld.calls.length, 0);

    const switchRow = kw2Row('DATE', 'switch1', [
      {code: 'FIX_DATE_AMOUNT', label: '日付・金額を修正して確定する', enabled: true},
      {code: 'EXCLUDE', label: '対象外にする', enabled: true}]);
    const switchWorld = kw2World([switchRow],
      {webAppResolveOtherReview: kw2Success({code: 'EXCLUDE'})});
    kw2Select(switchWorld, 'FIX_DATE_AMOUNT', '2026-01-07', '300');
    kw2Select(switchWorld, 'EXCLUDE');
    const switched = kw2Control(switchWorld, 'other-submit').fire('click')[0];
    switchWorld.ids['confirm-submit'].fire('click');
    await switched;
    await kw2Flush();
    const rpc = switchWorld.calls.filter((c) => c.name === 'webAppResolveOtherReview');
    assert.deepEqual(JSON.parse(JSON.stringify(rpc)),
      [{name: 'webAppResolveOtherReview', args: ['C001', 'switch1', 'EXCLUDE', {}]}]);
  });

  test('kw2 32: confirmation effect texts match the specification for every operation', () => {
    const keep = '取り消せません（戻すには管理者の操作が必要です）。';
    const rewind = 'ファイルを取込待ちに戻します。［記帳を実行］で取り込み直し、そのときもう一度確かめます。' +
      '戻すだけでは転記先に何も書きません。';
    const returned = 'ファイルを【要修正】にします。顧客に修正を依頼してください。' +
      '直ったら中央の一覧の［修正済み → 取込待ちに戻す］で戻せます。';
    const exclude = '転記行を消し、下の行を上へ詰めて、取引を対象外にします' +
      '（安全に詰められないときは行を空けたままにします）。' +
      '取り消せません（戻すには管理者による再取込が必要です）。';
    const expected = {
      POST_ZERO_AMOUNT: '要確認を確定し、いまの転記行の内容をそのまま残します。' + keep,
      POST_PRIOR_YEAR: '要確認を確定し、いまの転記行の内容をそのまま残します。' + keep,
      EXCLUDE: exclude,
      EXCLUDE_PRIOR_YEAR: exclude,
      CONFIRM_EMPTY_FILE: '0 件で正しいことを記録し、ファイルを【完了】にします。転記先には何も書きません。' + keep,
      APPROVE_COUNT_MISMATCH: rewind,
      APPROVE_SCAN_TRUNCATION: rewind,
      REGISTER_FORMAT: rewind,
      CONFIRM_DESTINATION_FIXED: rewind,
      REJECT_COUNT_MISMATCH: returned,
      RESIZE_INPUT: returned,
      KEEP_ORIGINAL_RESULT: 'この新しいファイルを【対象外】にします。既に取り込んだ元のファイルの結果は変わりません。' + keep,
      CANCEL_FILE: 'ファイルを【取消済】にします。転記先に行はありません。' + keep
    };
    const actual = clientEval('(' + JSON.stringify(Object.keys(expected)) +
      ').map(function(code) { return TEXT.otherEffect(code, {}); })');
    assert.deepEqual(actual, Object.values(expected));
    assert.equal(clientEval("TEXT.otherEffect('FIX_DATE_AMOUNT', {correctedDate: '2026-01-05', correctedAmount: '1200'})"),
      '入力した値だけを転記先の B列（利用日）・M列（金額）へ書いて確定します。利用日: 2026-01-05。金額: 1,200。' + keep);
  });

  const obLabel = {
    POST_PRIOR_YEAR: '前年の利用分として計上する',
    EXCLUDE_PRIOR_YEAR: '前年の利用分として対象外にする',
    POST_ZERO_AMOUNT: '0 円のまま計上する',
    EXCLUDE: '対象外にする',
    FIX_DATE_AMOUNT: '日付・金額を修正して確定する'
  };
  function obRow(id, typeLabel, options, extra = {}) {
    return Object.assign(kw2Row('PRIOR_YEAR', id), {
      typeLabel, fileName: '架空明細.csv', sourceRow: 2,
      options: options || [
        {code: 'POST_PRIOR_YEAR', label: obLabel.POST_PRIOR_YEAR, enabled: true},
        {code: 'EXCLUDE_PRIOR_YEAR', label: obLabel.EXCLUDE_PRIOR_YEAR, enabled: true},
        {code: 'EXCLUDE', label: obLabel.EXCLUDE, enabled: true}]
    }, extra);
  }
  function obZeroRow(id, options) {
    return obRow(id, '0円', options || [
      {code: 'POST_ZERO_AMOUNT', label: obLabel.POST_ZERO_AMOUNT, enabled: true},
      {code: 'EXCLUDE', label: obLabel.EXCLUDE, enabled: true}]);
  }
  function obBoxEntries(world) {
    return world.ids['other-review-list'].querySelectorAll('.other-select')
      .map((box) => ({box, id: box.closest('tr').dataset.reviewId}));
  }
  function obCheck(world, id, checked = true) {
    const entry = obBoxEntries(world).find((candidate) => candidate.id === id);
    assert.ok(entry, 'checkbox for ' + id);
    entry.box.checked = checked;
    entry.box.fire('change');
  }
  function obCheckAll(world, checked = true) {
    const box = world.root.querySelector('.other-select-all');
    assert.ok(box, 'select all');
    box.checked = checked;
    box.fire('change');
  }
  function obChoose(world, code) {
    const select = world.ids['other-bulk-op'];
    select.value = code;
    select.fire('change');
  }
  function obBulkCodes(world) {
    return world.ids['other-bulk-op'].querySelectorAll('option').map((option) => option.value);
  }
  function obSelected(world) {
    return Array.from(world.ui.state.otherSelectedIds).sort();
  }
  function obResolveCalls(world) {
    return world.calls.filter((call) => call.name === 'webAppResolveOtherReview');
  }
  function obSuccess(extra = {}) {
    return Object.assign({ok: true, resolved: 1, committed: 1, code: 'EXCLUDE_PRIOR_YEAR',
      typeLabel: '前年利用日', label: obLabel.EXCLUDE_PRIOR_YEAR, fileName: '架空明細.csv',
      unmetTexts: [], completedFiles: [], errors: [], notAttempted: 0}, extra);
  }

  test('ob 1: checkboxes appear only on rows whose bulk operation can run', () => {
    const selectable = obRow('selectable', '前年利用日');
    const fileRow = kw2Row('FORMAT_UNKNOWN', 'file1', [
      {code: 'CANCEL_FILE', label: '取消し', enabled: true}]);
    const problemRow = obRow('problem', '前年利用日', null, {problem: 'TRANSACTION_MISSING'});
    const disabledRow = obRow('disabled', '前年利用日', [
      {code: 'POST_PRIOR_YEAR', label: obLabel.POST_PRIOR_YEAR, enabled: false, disabledReason: '押せません'}]);
    const fixOnlyRow = kw2Row('DATE', 'fixonly');
    const world = kw2World([selectable, fileRow, problemRow, disabledRow, fixOnlyRow]);
    const table = world.ids['other-review-list'];
    assert.deepEqual(table.querySelectorAll('th').map((cell) => cell.textContent),
      ['', '種類', '内容', '元ファイル', '行', '操作']);
    const boxes = obBoxEntries(world);
    assert.deepEqual(boxes.map((entry) => entry.id), ['selectable']);
    assert.equal(boxes[0].box.getAttribute('aria-label'), 'この行を選ぶ');
    const selectAll = world.root.querySelector('.other-select-all');
    assert.equal(selectAll.getAttribute('aria-label'), '選べる行をすべて選ぶ');
    assert.equal(selectAll.disabled, false);
    for (const id of ['file1', 'problem', 'disabled', 'fixonly']) {
      const row = table.querySelectorAll('tr').find((candidate) => candidate.dataset.reviewId === id);
      assert.ok(row, id);
      assert.equal(row.children[0].children.length, 0, id + ' has an empty selection cell');
    }
    const none = kw2World([fileRow, fixOnlyRow]);
    assert.equal(none.ids['other-bulk'].hidden, true);
    assert.equal(none.root.querySelector('.other-select-all').disabled, true);
    assert.equal(none.ids['other-bulk-count'].textContent, '選択 0 件');
  });

  test('ob 2: select all toggles every selectable row and the count follows', () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')]);
    obCheckAll(world, true);
    assert.deepEqual(obSelected(world), ['r1', 'r2', 'r3']);
    assert.equal(world.root.querySelector('.other-select-all').checked, true);
    assert.equal(world.ids['other-bulk-count'].textContent, '選択 3 件');
    obCheckAll(world, false);
    assert.deepEqual(obSelected(world), []);
    assert.equal(world.root.querySelector('.other-select-all').checked, false);
    assert.equal(world.ids['other-bulk-count'].textContent, '選択 0 件');
    obCheckAll(world, true);
    obCheck(world, 'r2', false);
    assert.equal(world.root.querySelector('.other-select-all').checked, false);
    assert.deepEqual(obSelected(world), ['r1', 'r3']);
    assert.equal(world.ids['other-bulk-count'].textContent, '選択 2 件');
  });

  test('ob 3: the operation list is the common enabled bulk set in specification order', () => {
    const excludeDisabled = obRow('noexclude', '前年利用日', [
      {code: 'POST_PRIOR_YEAR', label: obLabel.POST_PRIOR_YEAR, enabled: true},
      {code: 'EXCLUDE_PRIOR_YEAR', label: obLabel.EXCLUDE_PRIOR_YEAR, enabled: true},
      {code: 'EXCLUDE', label: obLabel.EXCLUDE, enabled: false, disabledReason: '押せません'}]);
    const zeroOnly = obZeroRow('zeroonly', [
      {code: 'POST_ZERO_AMOUNT', label: obLabel.POST_ZERO_AMOUNT, enabled: true}]);
    const fixOnly = kw2Row('DATE', 'fixonly');
    const fixAndExclude = obRow('fixexclude', '前年利用日', [
      {code: 'FIX_DATE_AMOUNT', label: obLabel.FIX_DATE_AMOUNT, enabled: true},
      {code: 'EXCLUDE', label: obLabel.EXCLUDE, enabled: true}]);
    const fileRow = kw2Row('FORMAT_UNKNOWN', 'file1', [
      {code: 'CANCEL_FILE', label: '取消し', enabled: true}]);
    const world = kw2World([obRow('p1', '前年利用日'), obRow('p2', '前年利用日'),
      obZeroRow('z1'), excludeDisabled, zeroOnly, fixOnly, fixAndExclude, fileRow]);
    obCheck(world, 'p1');
    assert.deepEqual(obBulkCodes(world),
      ['', 'POST_PRIOR_YEAR', 'EXCLUDE_PRIOR_YEAR', 'EXCLUDE']);
    assert.equal(world.ids['other-bulk-hint'].textContent, '');
    assert.deepEqual(world.ids['other-bulk-op'].querySelectorAll('option').map((option) => option.textContent),
      ['操作を選ぶ', obLabel.POST_PRIOR_YEAR, obLabel.EXCLUDE_PRIOR_YEAR, obLabel.EXCLUDE]);
    obCheck(world, 'p2');
    obCheck(world, 'z1');
    assert.deepEqual(obBulkCodes(world), ['', 'EXCLUDE']);
    obCheck(world, 'p1', false); obCheck(world, 'p2', false); obCheck(world, 'z1', false);
    obCheck(world, 'noexclude');
    assert.deepEqual(obBulkCodes(world), ['', 'POST_PRIOR_YEAR', 'EXCLUDE_PRIOR_YEAR']);
    obCheck(world, 'noexclude', false);
    obCheck(world, 'p1');
    obChoose(world, 'POST_PRIOR_YEAR');
    assert.equal(world.ui.state.otherBulkCode, 'POST_PRIOR_YEAR');
    obCheck(world, 'zeroonly');
    assert.deepEqual(obBulkCodes(world), ['']);
    assert.equal(world.ui.state.otherBulkCode, '');
    assert.equal(world.ids['other-bulk-hint'].textContent,
      '選んだ行に共通の操作がありません。同じ種類の行だけを選んでください。');
    assert.equal(world.ids['other-bulk-button'].disabled, true);
    obCheck(world, 'zeroonly', false);
    obCheck(world, 'fixexclude');
    assert.deepEqual(obBulkCodes(world), ['', 'EXCLUDE']);
    assert.equal(obBulkCodes(world).includes('FIX_DATE_AMOUNT'), false);
    assert.equal(obBulkCodes(world).includes('CANCEL_FILE'), false);
    assert.equal(world.ids['other-bulk-hint'].textContent, '');
    // 日付・金額の修正だけが押せる行も、まとめ操作が押せるなら選べる。
    // その行だけを選んでも、帯の候補に FIX_DATE_AMOUNT は出ない。
    obCheck(world, 'p1', false);
    assert.deepEqual(obBulkCodes(world), ['', 'EXCLUDE']);
    assert.equal(obBulkCodes(world).includes('FIX_DATE_AMOUNT'), false);
  });

  browserAsyncTest('ob 4: the confirmation names the operation, counts, types and effect, and back sends nothing', async () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obZeroRow('z1')]);
    obCheckAll(world, true);
    obChoose(world, 'EXCLUDE');
    const bulk = world.ids['other-bulk-button'].fire('click')[0];
    assert.equal(world.ids['confirm-dialog'].open, true);
    assert.equal(world.ids['confirm-title'].textContent, obLabel.EXCLUDE);
    assert.equal(world.ids['confirm-intro'].textContent,
      '「その他の要確認」の 3 件（前年利用日 2 件、0円 1 件）にまとめて行います。' +
      clientEval("TEXT.otherEffect('EXCLUDE', {})") +
      ' サーバーでファイルごとにまとめて確定します（目安は 1 ファイル 20〜30 秒です）。' +
      '途中で［中止］を押すと、処理中のまとまりが終わったところで止まります（済んだ分は戻りません）。');
    assert.match(world.ids['confirm-intro'].textContent, /サーバーでファイルごとにまとめて確定します/);
    assert.equal(world.ids['confirm-intro'].textContent.includes('1 分に 2〜3 件が目安です'), false);
    world.ids['confirm-cancel'].fire('click');
    await bulk;
    assert.equal(obResolveCalls(world).length, 0);
    assert.deepEqual(obSelected(world), ['r1', 'r2', 'z1']);
    assert.equal(world.ui.state.otherBulkCode, 'EXCLUDE');
  });

  browserAsyncTest('ob 5: rows are sent together in table order with server progress', async () => {
    const rows = [obRow('r1', '前年利用日'), obRow('r2', '前年利用日'),
      obRow('r3', '前年利用日'), obRow('notselected', '前年利用日')];
    const world = kw2World(rows, {webAppResolveOtherReviewsBatch: {defer: true}});
    obCheckAll(world, false);
    obCheck(world, 'r1'); obCheck(world, 'r2'); obCheck(world, 'r3');
    obChoose(world, 'EXCLUDE_PRIOR_YEAR');
    const bulk = world.ids['other-bulk-button'].fire('click')[0];
    // 押した後に選んでも、対象は押した時点の選んだ 3 件のまま（§4-2）。
    obCheck(world, 'notselected');
    assert.deepEqual(obSelected(world), ['notselected', 'r1', 'r2', 'r3']);
    world.ids['confirm-submit'].fire('click');
    await kw2Flush();
    assert.deepEqual(pbuArgs(world), [['C001', ['r1', 'r2', 'r3'], 'EXCLUDE_PRIOR_YEAR']]);
    assert.equal(obResolveCalls(world).length, 0, 'U6: 1 件ずつの経路を呼ばない');
    assert.equal(world.pending.length, 1, 'only one call is in flight');
    assert.equal(world.ids['other-bulk-progress'].textContent,
      'まとめて確定中… 済み 0 / 3 件（サーバーでファイルごとに処理しています）');
    world.pending.shift().reply(pbuReply({code: 'EXCLUDE_PRIOR_YEAR',
      label: obLabel.EXCLUDE_PRIOR_YEAR, resolvedReviewIds: ['r1', 'r2', 'r3']}));
    await bulk; await kw2Flush();
    assert.equal(pbuCalls(world).length, 1, '応答の後に次を呼ばない');
    assert.equal(world.ids['other-bulk-progress'].textContent, '');
    // 実行の対象でなかった行は、押した後に選んでも選んだまま残る。
    assert.equal(world.ui.state.otherSelectedIds.has('notselected'), true);
  });

  browserAsyncTest('ob 6: all resolved shows success, clears the selection and reads both lists once', async () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')],
      {webAppResolveOtherReviewsBatch: pbuReply({code: 'EXCLUDE_PRIOR_YEAR',
        label: obLabel.EXCLUDE_PRIOR_YEAR, resolvedReviewIds: ['r1', 'r2', 'r3']})});
    obCheckAll(world, true);
    obChoose(world, 'EXCLUDE_PRIOR_YEAR');
    const bulk = world.ids['other-bulk-button'].fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await bulk; await kw2Flush();
    assert.equal(world.ids.notice.textContent,
      '「その他の要確認」 3 件をまとめて確定しました（前年の利用分として対象外にする）。');
    assert.match(world.ids.notice.className, /success/);
    assert.equal(world.ui.state.otherSelectedIds.size, 0);
    assert.equal(world.ui.state.otherBulkCode, '');
    assert.equal(world.calls.filter((call) => call.name === 'webAppListReviews').length, 1);
    assert.equal(world.calls.filter((call) => call.name === 'webAppListFolder').length, 1);
    assert.equal(world.ui.state.resolveBusy, false);
    assert.equal(world.ui.state.finalReviewedFor, null);
    assert.equal(world.ids['other-bulk-progress'].textContent, '');
    assert.equal(world.ids['other-bulk-stop'].hidden, true);
    assert.equal(world.ui.state.otherBulkRun, null);
  });

  browserAsyncTest('ob 7: a stopping result stops before the next call and keeps the rest selected', async () => {
    const label = '前年の利用分として対象外にする';
    const base = {code: 'EXCLUDE_PRIOR_YEAR', label: obLabel.EXCLUDE_PRIOR_YEAR};
    const cases = [
      {reply: pbuReply(Object.assign({}, base, {resolved: 1, resolvedReviewIds: ['r1'],
        errors: [{reviewId: 'r2', code: 'OPERATION_DISABLED',
          message: '（取引の状態 CANCELED では不可。管理者へ）'}],
        notAttemptedReviewIds: ['r3']})),
        message: '1 件を確定したところで止まりました（' + label + '）。' +
          '確定できなかった行が 1 件あります。残り 2 件は選んだままです。',
        details: ['架空明細.csv 2 行目：この操作は選べません（取引の状態 CANCELED では不可。管理者へ）。'],
        kept: ['r2', 'r3']},
      {reply: pbuReply(Object.assign({}, base, {resolved: 1, resolvedReviewIds: ['r1'],
        skippedByLeaseReviewIds: ['r2'], notAttemptedReviewIds: ['r3'],
        leaseConflicts: [{fileId: 'f1', fileName: '架空明細.csv', message: '使用中'}]})),
        message: '1 件を確定したところで止まりました（' + label + '）。' +
          'ほかの処理がファイルを使用中のため 1 件を見送りました（10 分ほど待ってからもう一度押してください）。' +
          '残り 2 件は選んだままです。', details: [], kept: ['r2', 'r3']},
      {reply: pbuReply(Object.assign({}, base, {resolved: 1, resolvedReviewIds: ['r1'],
        errors: [{fileId: 'f1', code: 'TEST', message: '後始末に失敗'}],
        notAttemptedReviewIds: ['r3']})),
        message: '1 件を確定したところで止まりました（' + label + '）。' +
          '確定の後始末に失敗したファイルがあります。残り 2 件は選んだままです。',
        details: ['後始末に失敗'], kept: ['r2', 'r3']},
      {reply: new Error('通信失敗'),
        message: '0 件を確定したところで止まりました（' + label + '）。' +
          '通信失敗。残り 3 件は選んだままです。', details: [], kept: ['r1', 'r2', 'r3']},
      {reply: {ok: false, code: 'OPERATION_NOT_BATCHABLE'},
        message: '0 件を確定したところで止まりました（' + label + '）。' +
          '処理に失敗しました。管理者へ連絡してください。残り 3 件は選んだままです。',
        details: [], kept: ['r1', 'r2', 'r3']}
    ];
    for (const item of cases) {
      const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')],
        {webAppResolveOtherReviewsBatch: item.reply});
      obCheckAll(world, true);
      obChoose(world, 'EXCLUDE_PRIOR_YEAR');
      const bulk = world.ids['other-bulk-button'].fire('click')[0];
      world.ids['confirm-submit'].fire('click');
      await bulk; await kw2Flush();
      assert.equal(pbuCalls(world).length, 1, item.message + ': 次を呼ばない（U4）');
      assert.equal(world.ids.notice.textContent, item.message + item.details.join(''), item.message);
      assert.match(world.ids.notice.className, /warning/, item.message);
      assert.deepEqual(obSelected(world), item.kept, item.message);
      assert.equal(world.calls.filter((call) => call.name === 'webAppListReviews').length, 1,
        item.message + ': 読み直しは 1 回');
      assert.equal(world.ids.notice.querySelectorAll('li').length, item.details.length, item.message);
    }
  });

  browserAsyncTest('ob 8: already settled and missing rows are skipped and counted', async () => {
    for (const code of ['ALREADY_SETTLED', 'REVIEW_NOT_FOUND']) {
      const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')],
        {webAppResolveOtherReviewsBatch: pbuReply({code: 'EXCLUDE_PRIOR_YEAR',
          label: obLabel.EXCLUDE_PRIOR_YEAR, resolved: 2, resolvedReviewIds: ['r1', 'r3'],
          errors: [{reviewId: 'r2', code, message: ''}]})});
      obCheckAll(world, true);
      obChoose(world, 'EXCLUDE_PRIOR_YEAR');
      const bulk = world.ids['other-bulk-button'].fire('click')[0];
      world.ids['confirm-submit'].fire('click');
      await bulk; await kw2Flush();
      assert.equal(pbuCalls(world).length, 1, code);
      assert.deepEqual(pbuArgs(world), [['C001', ['r1', 'r2', 'r3'], 'EXCLUDE_PRIOR_YEAR']], code);
      assert.equal(world.ids.notice.textContent,
        '「その他の要確認」 2 件をまとめて確定しました（前年の利用分として対象外にする）。1 件は既に片付いていました。');
      assert.match(world.ids.notice.className, /success/);
      assert.equal(world.ui.state.otherSelectedIds.size, 0);
      assert.equal(world.ui.state.otherBulkCode, '');
    }
  });

  browserAsyncTest('ob 9: a changed view stops the next call and keeps the new view alone', async () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')],
      {webAppResolveOtherReviewsBatch: {defer: true}});
    obCheckAll(world, true);
    obChoose(world, 'EXCLUDE_PRIOR_YEAR');
    const bulk = world.ids['other-bulk-button'].fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await kw2Flush();
    assert.equal(pbuCalls(world).length, 1);
    const state = world.ui.state;
    assert.notEqual(state.otherBulkRun, null);
    assert.equal(world.ids['other-bulk-progress'].textContent,
      'まとめて確定中… 済み 0 / 3 件（サーバーでファイルごとに処理しています）');
    // 切替の間だけ実行中の印を外し、顧客の切替の後始末（§3.3）を通す。
    state.resolveBusy = false;
    await world.ui.chooseCustomer('C002');
    await kw2Flush();
    assert.equal(state.selectedCustomerId, 'C002');
    assert.equal(state.otherBulkRun, null);
    assert.equal(world.ids['other-bulk-progress'].textContent, '');
    assert.equal(world.ids['other-bulk-stop'].hidden, true);
    const reviewsAfterSwitch = world.calls.filter((call) => call.name === 'webAppListReviews').length;
    const foldersAfterSwitch = world.calls.filter((call) => call.name === 'webAppListFolder').length;
    assert.equal(reviewsAfterSwitch, 1, 'the switch reads the other reviews once');
    assert.equal(foldersAfterSwitch, 1, 'the switch reads the folders once');
    world.pending.shift().reply(pbuReply({notAttemptedReviewIds: ['r2', 'r3']}));
    await bulk; await kw2Flush();
    assert.equal(pbuCalls(world).length, 1);
    assert.equal(world.ids.notice.textContent, '');
    assert.equal(state.selectedCustomerId, 'C002');
    assert.equal(state.resolveBusy, false);
    assert.equal(state.otherBulkRun, null);
    assert.equal(world.ids['other-bulk-progress'].textContent, '');
    assert.equal(world.ids['other-bulk-stop'].hidden, true);
    assert.equal(state.otherBulkCode, '');
    // 切替の読み直しだけで、実行の後始末からは読み直さない。
    assert.equal(world.calls.filter((call) => call.name === 'webAppListReviews').length, reviewsAfterSwitch);
    assert.equal(world.calls.filter((call) => call.name === 'webAppListFolder').length, foldersAfterSwitch);
  });

  browserAsyncTest('ob 10: stop appears only during the run and stops after the reply', async () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')],
      {webAppResolveOtherReviewsBatch: {defer: true}});
    obCheckAll(world, true);
    obChoose(world, 'EXCLUDE_PRIOR_YEAR');
    assert.equal(world.ids['other-bulk-stop'].hidden, true);
    const bulk = world.ids['other-bulk-button'].fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await kw2Flush();
    assert.equal(world.ids['other-bulk-stop'].hidden, false);
    assert.equal(world.ids['other-bulk-stop'].disabled, false);
    world.ids['other-bulk-stop'].fire('click');
    assert.equal(world.ids['other-bulk-stop'].disabled, true);
    world.pending.shift().reply(pbuReply({resolved: 1, resolvedReviewIds: ['r1'],
      notAttemptedReviewIds: ['r2', 'r3']}));
    await bulk; await kw2Flush();
    assert.equal(pbuCalls(world).length, 1);
    assert.equal(world.ids.notice.textContent,
      '中止しました。1 件を確定しました（前年の利用分として対象外にする）。残り 2 件は選んだままです。');
    assert.match(world.ids.notice.className, /warning/);
    assert.deepEqual(obSelected(world), ['r2', 'r3']);
    assert.equal(world.ui.state.otherBulkCode, 'EXCLUDE_PRIOR_YEAR');
    assert.equal(world.ids['other-bulk-stop'].hidden, true);
  });

  browserAsyncTest('ob 11: every mutating control is disabled during the run', async () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日')],
      {webAppResolveOtherReviewsBatch: {defer: true}});
    obCheckAll(world, true);
    obChoose(world, 'EXCLUDE_PRIOR_YEAR');
    const bulk = world.ids['other-bulk-button'].fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await kw2Flush();
    for (const name of ['other-op', 'other-submit', 'other-date', 'other-amount'])
      assert.equal(kw2Control(world, name) ? kw2Control(world, name).disabled : true, true, name);
    for (const box of world.root.querySelectorAll('.other-select')) assert.equal(box.disabled, true);
    assert.equal(world.root.querySelector('.other-select-all').disabled, true);
    assert.equal(world.ids['other-bulk-op'].disabled, true);
    assert.equal(world.ids['other-bulk-button'].disabled, true);
    assert.equal(world.ids['resolve-button'].disabled, true);
    assert.deepEqual(world.ids['other-bulk-button'].fire('click'), []);
    assert.equal(pbuCalls(world).length, 1);
    world.pending.shift().reply(pbuReply({resolved: 2, resolvedReviewIds: ['r1', 'r2']}));
    await bulk; await kw2Flush();
    assert.equal(pbuCalls(world).length, 1);

    for (const busy of ['importBusy', 'formatBusy']) {
      const other = kw2World([obRow('b1', '前年利用日')]);
      obCheckAll(other, true);
      obChoose(other, 'EXCLUDE_PRIOR_YEAR');
      other.ui.state[busy] = true;
      other.ui.renderSelection();
      assert.equal(other.ids['other-bulk-op'].disabled, true, busy);
      assert.equal(other.ids['other-bulk-button'].disabled, true, busy);
      assert.equal(other.root.querySelector('.other-select').disabled, true, busy);
      assert.equal(other.root.querySelector('.other-select-all').disabled, true, busy);
      assert.deepEqual(other.ids['other-bulk-button'].fire('click'), []);
      assert.equal(pbuCalls(other).length, 0, busy);
      assert.equal(obResolveCalls(other).length, 0, busy);
    }
  });

  browserAsyncTest('ob 12: reloading drops vanished or unselectable rows and a customer switch clears the bulk state', async () => {
    let rows = [obRow('keep', '前年利用日'), obRow('gone', '前年利用日')];
    const world = kw2World(rows, {webAppListReviews: () => ({reviews: [], partnerTotal: 0,
      otherReviews: rows, otherTotal: rows.length})});
    obCheck(world, 'keep'); obCheck(world, 'gone'); obChoose(world, 'POST_PRIOR_YEAR');
    assert.deepEqual(obSelected(world), ['gone', 'keep']);
    rows = [obRow('keep', '前年利用日'),
      Object.assign(obRow('gone', '前年利用日'), {problem: 'TRANSACTION_MISSING'})];
    await world.ui.loadReviews('C001', 0, world.ui.state.viewGeneration);
    assert.deepEqual(obSelected(world), ['keep']);
    assert.equal(world.ui.state.otherBulkCode, 'POST_PRIOR_YEAR');
    rows = [Object.assign(obRow('keep', '前年利用日'), {problem: 'TRANSACTION_MISSING'})];
    await world.ui.loadReviews('C001', 0, world.ui.state.viewGeneration);
    assert.deepEqual(obSelected(world), []);
    assert.equal(world.ui.state.otherBulkCode, '');
    assert.equal(world.ids['other-bulk'].hidden, true);

    const switching = kw2World([obRow('s1', '前年利用日')]);
    obCheck(switching, 's1'); obChoose(switching, 'EXCLUDE_PRIOR_YEAR');
    await switching.ui.chooseCustomer('C002');
    assert.equal(switching.ui.state.otherSelectedIds.size, 0);
    assert.equal(switching.ui.state.otherBulkCode, '');
    assert.equal(switching.ui.state.selectedCustomerId, 'C002');
  });

  browserAsyncTest('ob 13: one-row resolution still sends only that row', async () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')],
      {webAppResolveOtherReview: obSuccess({code: 'EXCLUDE', label: obLabel.EXCLUDE})});
    obCheck(world, 'r2'); obCheck(world, 'r3');
    kw2Select(world, 'EXCLUDE');
    const pending = kw2Control(world, 'other-submit').fire('click')[0];
    world.ids['confirm-submit'].fire('click');
    await pending; await kw2Flush();
    assert.deepEqual(JSON.parse(JSON.stringify(obResolveCalls(world).map((call) => call.args))),
      [['C001', 'r1', 'EXCLUDE', {}]]);
    assert.match(world.ids.notice.textContent, /の要確認を確定しました/);
    assert.deepEqual(obSelected(world), ['r2', 'r3']);
    assert.equal(world.ui.state.resolveBusy, false);
  });

  /** サーバーでまとめて計上する経路の応答（§6.2 の道具）。 */
  function pbuReply(extra = {}) {
    return Object.assign({ok: true, code: 'POST_PRIOR_YEAR', label: obLabel.POST_PRIOR_YEAR,
      resolved: 3, committed: 2, resolvedReviewIds: ['r1', 'r2', 'r3'], unmetTexts: [],
      errors: [], skippedByLeaseReviewIds: [], leaseConflicts: [], notAttemptedReviewIds: [],
      completedFiles: [], deferredCommits: 0}, extra);
  }
  function pbuCalls(world) {
    return world.calls.filter((call) => call.name === 'webAppResolveOtherReviewsBatch');
  }
  function pbuArgs(world) {
    return JSON.parse(JSON.stringify(pbuCalls(world).map((call) => call.args)));
  }
  function pbuNoticeText(world) {
    return world.ids.notice.textContent;
  }
  function pbuThreeRows() {
    return [obRow('r1', '前年利用日'), obRow('r2', '前年利用日'), obRow('r3', '前年利用日')];
  }
  function pbuConfirm(code, typeLabel = '前年利用日') {
    return '「その他の要確認」の 3 件（' + typeLabel + ' 3 件）にまとめて行います。' +
      clientEval("TEXT.otherEffect('" + code + "', {})") +
      ' サーバーでファイルごとにまとめて確定します（目安は 1 ファイル 20〜30 秒です）。' +
      '途中で［中止］を押すと、処理中のまとまりが終わったところで止まります（済んだ分は戻りません）。';
  }
  function pbuStart(world, code = 'POST_PRIOR_YEAR', submit = true) {
    obCheckAll(world, true);
    obChoose(world, code);
    const bulk = world.ids['other-bulk-button'].fire('click')[0];
    if (submit) world.ids['confirm-submit'].fire('click');
    return bulk;
  }

  browserAsyncTest('pbu 1: 計上はファイルごとにまとめて呼び、確認の文と進み具合を出す', async () => {
    for (const scenario of [
      {code: 'POST_PRIOR_YEAR', label: obLabel.POST_PRIOR_YEAR, ids: ['r1', 'r2', 'r3'],
        rows: pbuThreeRows()},
      {code: 'POST_ZERO_AMOUNT', label: obLabel.POST_ZERO_AMOUNT, ids: ['z1', 'z2', 'z3'],
        typeLabel: '0円', rows: ['z1', 'z2', 'z3'].map((id) => obZeroRow(id))}
    ]) {
      const world = kw2World(scenario.rows, {webAppResolveOtherReviewsBatch: {defer: true}});
      const bulk = pbuStart(world, scenario.code, false);
      assert.equal(world.ids['confirm-dialog'].open, true);
      assert.equal(world.ids['confirm-title'].textContent, scenario.label);
      assert.equal(world.ids['confirm-intro'].textContent,
        pbuConfirm(scenario.code, scenario.typeLabel || '前年利用日'));
      assert.match(world.ids['confirm-intro'].textContent, /サーバーでファイルごとにまとめて確定します/);
      assert.match(world.ids['confirm-intro'].textContent, /目安は 1 ファイル 20〜30 秒です/);
      // U2: 確認で［戻る］なら 1 回も呼ばず、選択はそのまま。
      world.ids['confirm-cancel'].fire('click');
      await bulk;
      assert.equal(pbuCalls(world).length, 0, 'U2: 戻るなら呼ばない');
      assert.deepEqual(obSelected(world), scenario.ids);
      const confirmed = pbuStart(world, scenario.code, false);
      world.ids['confirm-submit'].fire('click');
      await kw2Flush();
      assert.deepEqual(pbuArgs(world), [['C001', scenario.ids, scenario.code]]);
      assert.equal(obResolveCalls(world).length, 0, 'U6: 1 件ずつの経路を呼ばない');
      assert.equal(world.pending.length, 1, 'U3: 応答を待つ');
      assert.equal(world.ids['other-bulk-progress'].textContent,
        'まとめて確定中… 済み 0 / 3 件（サーバーでファイルごとに処理しています）');
      world.pending.shift().reply(pbuReply({code: scenario.code, label: scenario.label,
        resolvedReviewIds: scenario.ids}));
      await confirmed; await kw2Flush();
      assert.equal(pbuCalls(world).length, 1, '応答の後に次を呼ばない');
    }
  });

  browserAsyncTest('pbu 2: 全部済んだお知らせと後始末', async () => {
    const cases = [
      {reply: pbuReply(),
        expected: '「その他の要確認」 3 件をまとめて確定しました（前年の利用分として計上する）。'},
      {reply: pbuReply({unmetTexts: ['取引先が未解決']}),
        expected: '「その他の要確認」 3 件をまとめて確定しました（前年の利用分として計上する）。' +
          '1 件は取引がまだ確定していません（取引先が未解決）。'},
      {reply: pbuReply({resolved: 2, resolvedReviewIds: ['r1', 'r2'],
        completedFiles: [{fileId: 'f1', fileName: '架空明細.csv', stateLabel: '完了 (COMPLETED)'}],
        errors: [{reviewId: 'r3', code: 'ALREADY_SETTLED', message: ''}]}),
        expected: '「その他の要確認」 2 件をまとめて確定しました（前年の利用分として計上する）。' +
          'ファイル 1 本の要確認がすべて片付きました。1 件は既に片付いていました。'}
    ];
    for (const item of cases) {
      const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: item.reply});
      const bulk = pbuStart(world);
      await bulk; await kw2Flush();
      assert.equal(pbuNoticeText(world), item.expected);
      assert.match(world.ids.notice.className, /success/);
      assert.equal(world.ui.state.otherSelectedIds.size, 0);
      assert.equal(world.ui.state.otherBulkCode, '');
      assert.equal(world.calls.filter((call) => call.name === 'webAppListReviews').length, 1, 'U7');
      assert.equal(world.calls.filter((call) => call.name === 'webAppListFolder').length, 1, 'U7');
      assert.equal(world.ui.state.resolveBusy, false);
      assert.equal(world.ui.state.finalReviewedFor, null);
      assert.equal(world.ids['other-bulk-progress'].textContent, '');
      assert.equal(world.ids['other-bulk-stop'].hidden, true);
    }
  });

  browserAsyncTest('pbu 3: 戻った notAttempted のうち前に送った ID だけを続けて呼ぶ', async () => {
    const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: {defer: true}});
    const bulk = pbuStart(world);
    await kw2Flush();
    world.pending.shift().reply(pbuReply({resolved: 2, committed: 2,
      resolvedReviewIds: ['r1', 'r2'], notAttemptedReviewIds: ['r3', 'zz']}));
    await kw2Flush();
    assert.deepEqual(pbuArgs(world), [
      ['C001', ['r1', 'r2', 'r3'], 'POST_PRIOR_YEAR'],
      ['C001', ['r3'], 'POST_PRIOR_YEAR']
    ]);
    assert.equal(world.pending.length, 1);
    assert.equal(world.ids['other-bulk-progress'].textContent,
      'まとめて確定中… 済み 2 / 3 件（サーバーでファイルごとに処理しています）');
    world.pending.shift().reply(pbuReply({resolved: 1, committed: 1, resolvedReviewIds: ['r3']}));
    await bulk; await kw2Flush();
    assert.equal(pbuNoticeText(world),
      '「その他の要確認」 3 件をまとめて確定しました（前年の利用分として計上する）。');
    assert.equal(world.calls.filter((call) => call.name === 'webAppListReviews').length, 1);
    assert.equal(world.calls.filter((call) => call.name === 'webAppListFolder').length, 1);
    assert.equal(world.ui.state.otherSelectedIds.size, 0);
  });

  browserAsyncTest('pbu 4: 失敗・リース見送り・後始末の失敗・例外・ok:false では次を呼ばない', async () => {
    const cases = [
      {name: 'disabled', reply: pbuReply({resolved: 1, resolvedReviewIds: ['r1'],
        errors: [{reviewId: 'r2', code: 'OPERATION_DISABLED',
          message: '（取引の状態 CANCELED では不可。管理者へ）'}],
        notAttemptedReviewIds: ['r3']}),
        message: '1 件を確定したところで止まりました（前年の利用分として計上する）。' +
          '確定できなかった行が 1 件あります。残り 2 件は選んだままです。',
        details: ['架空明細.csv 2 行目：この操作は選べません（取引の状態 CANCELED では不可。管理者へ）。'],
        kept: ['r2', 'r3']},
      {name: 'lease', reply: pbuReply({resolved: 1, resolvedReviewIds: ['r1'],
        skippedByLeaseReviewIds: ['r2'], notAttemptedReviewIds: ['r3'],
        leaseConflicts: [{fileId: 'f1', fileName: '架空明細.csv', message: '使用中'}]}),
        message: '1 件を確定したところで止まりました（前年の利用分として計上する）。' +
          'ほかの処理がファイルを使用中のため 1 件を見送りました（10 分ほど待ってからもう一度押してください）。' +
          '残り 2 件は選んだままです。', details: [], kept: ['r2', 'r3']},
      {name: 'cleanup', reply: pbuReply({resolved: 1, resolvedReviewIds: ['r1'],
        errors: [{fileId: 'f1', code: 'TEST', message: '後始末に失敗'}],
        notAttemptedReviewIds: ['r3']}),
        message: '1 件を確定したところで止まりました（前年の利用分として計上する）。' +
          '確定の後始末に失敗したファイルがあります。残り 2 件は選んだままです。',
        details: ['後始末に失敗'], kept: ['r2', 'r3']},
      {name: 'exception', reply: new Error('通信失敗'),
        message: '0 件を確定したところで止まりました（前年の利用分として計上する）。' +
          '通信失敗。残り 3 件は選んだままです。', details: [], kept: ['r1', 'r2', 'r3']},
      {name: 'batchable', reply: {ok: false, code: 'OPERATION_NOT_BATCHABLE'},
        message: '0 件を確定したところで止まりました（前年の利用分として計上する）。' +
          '処理に失敗しました。管理者へ連絡してください。残り 3 件は選んだままです。',
        details: [], kept: ['r1', 'r2', 'r3']}
    ];
    for (const item of cases) {
      const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: item.reply});
      const bulk = pbuStart(world);
      await bulk; await kw2Flush();
      assert.equal(pbuCalls(world).length, 1, item.name + ': 次を呼ばない（U4）');
      assert.equal(world.ids.notice.textContent,
        item.message + item.details.join(''), item.name);
      assert.match(world.ids.notice.className, /warning/, item.name);
      assert.deepEqual(obSelected(world), item.kept, item.name);
      assert.equal(world.calls.filter((call) => call.name === 'webAppListReviews').length, 1,
        item.name + ': 読み直しは 1 回');
      assert.equal(world.ids.notice.querySelectorAll('li').length, item.details.length, item.name);
    }
  });

  browserAsyncTest('pbu 5: 既に片付いていた件は止めずに外す', async () => {
    for (const code of ['ALREADY_SETTLED', 'REVIEW_NOT_FOUND']) {
      const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: pbuReply({
        resolved: 2, resolvedReviewIds: ['r1', 'r3'],
        errors: [{reviewId: 'r2', code, message: ''}]})});
      const bulk = pbuStart(world);
      await bulk; await kw2Flush();
      assert.equal(pbuNoticeText(world),
        '「その他の要確認」 2 件をまとめて確定しました（前年の利用分として計上する）。1 件は既に片付いていました。');
      assert.match(world.ids.notice.className, /success/);
      assert.deepEqual(obSelected(world), []);
      assert.equal(pbuCalls(world).length, 1, code);
    }
  });

  browserAsyncTest('pbu 6: 中止は応答の後で止まり、次の呼出しをしない', async () => {
    const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: {defer: true}});
    const bulk = pbuStart(world);
    await kw2Flush();
    world.ids['other-bulk-stop'].fire('click');
    assert.equal(world.ids['other-bulk-stop'].disabled, true);
    world.pending.shift().reply(pbuReply({resolved: 1, resolvedReviewIds: ['r1'],
      notAttemptedReviewIds: ['r2', 'r3']}));
    await bulk; await kw2Flush();
    assert.equal(pbuCalls(world).length, 1, 'U4');
    assert.equal(pbuNoticeText(world),
      '中止しました。1 件を確定しました（前年の利用分として計上する）。残り 2 件は選んだままです。');
    assert.match(world.ids.notice.className, /warning/);
    assert.deepEqual(obSelected(world), ['r2', 'r3']);
    assert.equal(world.ui.state.otherBulkCode, 'POST_PRIOR_YEAR');
    assert.equal(world.ids['other-bulk-stop'].hidden, true);
  });

  browserAsyncTest('pbu 7: 画面が変わったら次を呼ばず、お知らせも出さない', async () => {
    const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: {defer: true}});
    const bulk = pbuStart(world);
    await kw2Flush();
    assert.equal(pbuCalls(world).length, 1);
    const state = world.ui.state;
    assert.notEqual(state.otherBulkRun, null);
    // 切替の間だけ実行中の印を外し、顧客の切替の後始末（spec_other_reviews_bulk §3.3）を通す。
    state.resolveBusy = false;
    await world.ui.chooseCustomer('C002');
    await kw2Flush();
    assert.equal(state.selectedCustomerId, 'C002');
    const reviewsAfterSwitch = world.calls.filter((call) => call.name === 'webAppListReviews').length;
    world.pending.shift().reply(pbuReply({notAttemptedReviewIds: ['r2', 'r3']}));
    await bulk; await kw2Flush();
    assert.equal(pbuCalls(world).length, 1, 'U4');
    assert.equal(world.ids.notice.textContent, '');
    assert.equal(state.selectedCustomerId, 'C002');
    assert.equal(state.resolveBusy, false);
    assert.equal(state.otherBulkRun, null);
    assert.equal(world.ids['other-bulk-progress'].textContent, '');
    assert.equal(world.calls.filter((call) => call.name === 'webAppListReviews').length,
      reviewsAfterSwitch, '実行の後始末からは読み直さない');
  });

  browserAsyncTest('pbu 8: 進まないときは次を呼ばず、全部済んだと言わない', async () => {
    const stuckCases = [
      {reply: pbuReply({resolved: 0, committed: 0, resolvedReviewIds: [],
        notAttemptedReviewIds: ['r1', 'r2', 'r3']})},
      {reply: pbuReply({resolved: 0, committed: 0, resolvedReviewIds: [],
        notAttemptedReviewIds: []})}
    ];
    for (const item of stuckCases) {
      const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: item.reply});
      const bulk = pbuStart(world);
      await bulk; await kw2Flush();
      assert.equal(pbuCalls(world).length, 1, 'U4');
      assert.equal(pbuNoticeText(world),
        '0 件を確定したところで止まりました（前年の利用分として計上する）。' +
        '時間が足りず、残りを確定できませんでした。もう一度押してください。残り 3 件は選んだままです。');
      assert.match(world.ids.notice.className, /warning/);
      assert.deepEqual(obSelected(world), ['r1', 'r2', 'r3']);
      assert.equal(world.ui.state.otherBulkCode, 'POST_PRIOR_YEAR');
    }
  });

  browserAsyncTest('pbu 9: 実行中はすべての確定操作が押せず、二度押しても呼ばない', async () => {
    const world = kw2World([obRow('r1', '前年利用日'), obRow('r2', '前年利用日')],
      {webAppResolveOtherReviewsBatch: {defer: true}});
    const bulk = pbuStart(world);
    await kw2Flush();
    for (const name of ['other-op', 'other-submit', 'other-date', 'other-amount'])
      assert.equal(kw2Control(world, name) ? kw2Control(world, name).disabled : true, true, name);
    for (const box of world.root.querySelectorAll('.other-select')) assert.equal(box.disabled, true);
    assert.equal(world.root.querySelector('.other-select-all').disabled, true);
    assert.equal(world.ids['other-bulk-op'].disabled, true);
    assert.equal(world.ids['other-bulk-button'].disabled, true);
    assert.equal(world.ids['resolve-button'].disabled, true);
    assert.deepEqual(world.ids['other-bulk-button'].fire('click'), []);
    assert.equal(pbuCalls(world).length, 1, 'U5');
    world.pending.shift().reply(pbuReply({resolved: 2, resolvedReviewIds: ['r1', 'r2']}));
    await bulk; await kw2Flush();
    assert.equal(pbuCalls(world).length, 1);
  });

  browserAsyncTest('pbu 10: 4 つの操作のどれでも、まとめて確定は webAppResolveOtherReviewsBatch を呼ぶ', async () => {
    const scenarios = [
      {code: 'POST_PRIOR_YEAR', label: obLabel.POST_PRIOR_YEAR, ids: ['r1', 'r2', 'r3'],
        rows: pbuThreeRows()},
      {code: 'EXCLUDE_PRIOR_YEAR', label: obLabel.EXCLUDE_PRIOR_YEAR, ids: ['r1', 'r2', 'r3'],
        rows: pbuThreeRows()},
      {code: 'POST_ZERO_AMOUNT', label: obLabel.POST_ZERO_AMOUNT, ids: ['z1', 'z2', 'z3'],
        rows: ['z1', 'z2', 'z3'].map((id) => obZeroRow(id))},
      {code: 'EXCLUDE', label: obLabel.EXCLUDE, ids: ['r1', 'r2', 'r3'],
        rows: pbuThreeRows()}
    ];
    for (const scenario of scenarios) {
      const world = kw2World(scenario.rows, {webAppResolveOtherReviewsBatch: pbuReply({
        code: scenario.code, label: scenario.label, resolvedReviewIds: scenario.ids})});
      const bulk = pbuStart(world, scenario.code, false);
      const intro = world.ids['confirm-intro'].textContent;
      assert.match(intro, /サーバーでファイルごとにまとめて確定します/, scenario.code);
      assert.equal(intro.includes('1 件ずつ順に確定します'), false, scenario.code);
      world.ids['confirm-submit'].fire('click');
      await bulk; await kw2Flush();
      assert.deepEqual(pbuArgs(world), [['C001', scenario.ids, scenario.code]], scenario.code);
      assert.equal(obResolveCalls(world).length, 0, scenario.code);
      assert.match(world.ids.notice.className, /success/, scenario.code);
    }
  });

  browserAsyncTest('xbu 1: 対象外もサーバーでまとめて呼び、確認の文と引数が正しい', async () => {
    for (const scenario of [
      {code: 'EXCLUDE_PRIOR_YEAR', label: obLabel.EXCLUDE_PRIOR_YEAR},
      {code: 'EXCLUDE', label: obLabel.EXCLUDE}
    ]) {
      const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: {defer: true}});
      const bulk = pbuStart(world, scenario.code, false);
      assert.equal(world.ids['confirm-dialog'].open, true);
      assert.equal(world.ids['confirm-title'].textContent, scenario.label);
      assert.equal(world.ids['confirm-intro'].textContent,
        pbuConfirm(scenario.code, '前年利用日'));
      assert.match(world.ids['confirm-intro'].textContent, /サーバーでファイルごとにまとめて確定します/);
      assert.equal(world.ids['confirm-intro'].textContent.includes('1 件ずつ順に確定します'), false);
      world.ids['confirm-submit'].fire('click');
      await kw2Flush();
      assert.deepEqual(pbuArgs(world), [['C001', ['r1', 'r2', 'r3'], scenario.code]]);
      assert.equal(obResolveCalls(world).length, 0, 'V1: 1 件ずつの経路を呼ばない');
      assert.equal(world.pending.length, 1, '同時に 2 つ呼ばない');
      world.pending.shift().reply(pbuReply({code: scenario.code, label: scenario.label,
        resolvedReviewIds: ['r1', 'r2', 'r3']}));
      await bulk; await kw2Flush();
      assert.equal(pbuCalls(world).length, 1);
      assert.match(world.ids.notice.className, /success/);
    }
  });

  browserAsyncTest('xbu 2: 対象外が全部済んだら成功のお知らせだけを出す', async () => {
    const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: pbuReply({
      code: 'EXCLUDE', label: obLabel.EXCLUDE, committed: 0, unmetTexts: [],
      resolvedReviewIds: ['r1', 'r2', 'r3']})});
    const bulk = pbuStart(world, 'EXCLUDE');
    await bulk; await kw2Flush();
    assert.equal(world.ids.notice.textContent,
      '「その他の要確認」 3 件をまとめて確定しました（対象外にする）。');
    assert.match(world.ids.notice.className, /success/);
    assert.equal(world.ids.notice.textContent.includes('取引がまだ確定していません'), false);
    assert.equal(world.ui.state.otherSelectedIds.size, 0);
    assert.equal(world.ui.state.otherBulkCode, '');
    assert.equal(pbuCalls(world).length, 1);
  });

  browserAsyncTest('xbu 3: 対象外の失敗はサーバーの文をそのまま詳細に出す', async () => {
    const cases = [
      {code: 'DESTINATION_ROW_MISMATCH',
        message: '転記先の行がこの取引の行と一致しません（行が動いたか、別の取引の行になっています）。管理者へ連絡してください。'},
      {code: 'FREEE_IMPORTED',
        message: 'freee に取り込み済みの取引です。画面からは対象外にできません。管理者へ連絡してください。'},
      {code: 'DESTINATION_VALUE_MISMATCH',
        message: '転記行を空にしたあと読み返すと値が残っていました。取引は対象外にしていません。管理者へ連絡してください。'},
      {code: 'DUPLICATE_TRANSACTION',
        message: '同じ取引の要確認がほかにも選ばれています。対象外は取引ごとなので、1 件だけ選んでください。'}
    ];
    for (const item of cases) {
      const world = kw2World(pbuThreeRows(), {webAppResolveOtherReviewsBatch: pbuReply({
        code: 'EXCLUDE_PRIOR_YEAR', label: obLabel.EXCLUDE_PRIOR_YEAR,
        resolved: 2, committed: 0, resolvedReviewIds: ['r1', 'r3'],
        errors: [{reviewId: 'r2', code: item.code, message: item.message}],
        notAttemptedReviewIds: ['r3']})});
      const bulk = pbuStart(world, 'EXCLUDE_PRIOR_YEAR');
      await bulk; await kw2Flush();
      assert.equal(pbuCalls(world).length, 1, item.code + ': 次を呼ばない');
      assert.equal(world.ids.notice.textContent,
        '2 件を確定したところで止まりました（前年の利用分として対象外にする）。' +
        '確定できなかった行が 1 件あります。残り 1 件は選んだままです。' +
        '架空明細.csv 2 行目：' + item.message, item.code);
      assert.equal(world.ids.notice.querySelectorAll('li').length, 1, item.code);
      assert.equal(world.ids.notice.querySelector('li').textContent,
        '架空明細.csv 2 行目：' + item.message, item.code);
      assert.equal(obResolveCalls(world).length, 0, item.code);
      assert.deepEqual(obSelected(world), ['r2'], item.code);
    }
  });

  test('rf 8: 両方の表のリンクの上にカード名を出しカード名で絞れる', () => {
    const world = browserWorld();
    const {state} = world.ui;
    const names = ['架空カードＡ', null, '', '架空カードＢ'];
    state.selectedCustomerId = 'C001';
    state.reviews = names.map((cardFolderName, index) => ({
      reviewId: 'rf_partner_' + index, fileId: 'rf_source_' + index,
      fileName: '架空明細.csv', merchantOriginal: '架空店', cardFolderName
    }));
    state.partnerTotal = state.reviews.length;
    state.otherReviews = names.map((cardFolderName, index) => Object.assign(
      kw2Row('FORMAT_UNKNOWN', 'rf_other_' + index), {cardFolderName, fileName: '架空不明.csv'}));
    state.otherTotal = state.otherReviews.length;
    world.ui.renderSelection();
    const partnerCells = world.ids['review-table'].querySelectorAll('.review-file');
    const otherCells = world.ids['other-review-list'].querySelectorAll('tr')
      .filter((row) => row.dataset.reviewId).map((row) => row.children[3]);
    for (const cells of [partnerCells, otherCells]) {
      assert.equal(cells.length, 4);
      cells.forEach((cell, index) => {
        const folders = cell.querySelectorAll('.review-folder');
        assert.equal(folders.length, names[index] ? 1 : 0);
        const link = cell.querySelector('a');
        assert.ok(link);
        assert.equal(link.target, '_blank');
        assert.equal(link.rel, 'noopener noreferrer');
        if (names[index]) {
          assert.equal(cell.firstChild, folders[0]);
          assert.equal(folders[0].tagName, 'DIV');
          assert.equal(folders[0].textContent, names[index]);
          assert.equal(cell.children[1], link);
        } else assert.equal(cell.firstChild, link);
      });
    }
    state.reviewFilter = ' 架空 ｶｰﾄﾞ a ';
    world.ui.renderSelection();
    assert.deepEqual(world.ids['review-table'].querySelectorAll('tr')
      .filter((row) => row.dataset.reviewId).map((row) => row.dataset.reviewId), ['rf_partner_0']);
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    assert.match(source, /id="review-filter"[^>]*placeholder="摘要・カード・ファイル名で絞り込み"/);
    const css = /\.review-folder\s*\{([^}]+)\}/.exec(source);
    assert.ok(css);
    assert.match(css[1], /font-size:\s*11px/);
    assert.match(css[1], /color:\s*var\(--muted\)/);
    assert.match(css[1], /overflow-wrap:\s*anywhere/);
  });

  test('rf 9: カード名をHTMLとして解釈せずtextContentだけで描く', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    const helper = /function appendReviewFileCell\(cell, review\)\s*\{[\s\S]*?\n    \}/.exec(source);
    assert.ok(helper);
    assert.doesNotMatch(helper[0], /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    const name = '<img src=x onerror="rf_probe()">架空カード';
    const world = kw2World([Object.assign(kw2Row('FORMAT_UNKNOWN', 'rf_literal_other'),
      {cardFolderName: name})]);
    world.ui.state.reviews = [{reviewId: 'rf_literal_partner', fileId: 'rf_literal_source',
      fileName: '架空明細.csv', merchantOriginal: '架空店', cardFolderName: name}];
    world.ui.state.partnerTotal = 1;
    world.ui.renderSelection();
    for (const id of ['review-table', 'other-review-list']) {
      const folders = world.ids[id].querySelectorAll('.review-folder');
      assert.equal(folders.length, 1);
      assert.equal(folders[0].textContent, name);
      assert.equal(folders[0].children.length, 1);
      assert.equal(folders[0].firstChild.tagName, '#TEXT');
      assert.equal(world.ids[id].querySelectorAll('img').length, 0);
    }
  });
  function dlMoveHtml() {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    const body = /<body>([\s\S]*?)<script>/.exec(source);
    assert.ok(body);
    return body[1];
  }
  test('move 1: destinations follow review content and the final actions close the review panel body', () => {
    const reviews = /<section class="panel reviews"[\s\S]*?(?=<section class="panel|<\/main>)/.exec(dlMoveHtml());
    assert.ok(reviews);
    const panel = reviews[0];
    const destination = panel.indexOf('<div id="destination-list" hidden></div>');
    assert.ok(destination >= 0, 'destinations belong in the review panel');
    const other = panel.indexOf('id="other-review-section"');
    assert.ok(other >= 0);
    const otherEnd = panel.indexOf('</section>', other);
    assert.ok(otherEnd >= 0);
    assert.ok(destination > otherEnd, 'destinations follow the other reviews');
    const content = panel.indexOf('<div id="review-content"');
    assert.ok(content >= 0);
    let depth = 0, contentEnd = -1;
    for (const tag of panel.slice(content).matchAll(/<\/?div\b[^>]*>/g)) {
      depth += tag[0].startsWith('</') ? -1 : 1;
      if (depth === 0) {
        contentEnd = content + tag.index + tag[0].length;
        break;
      }
    }
    assert.ok(contentEnd >= 0);
    assert.ok(destination >= contentEnd, 'destinations stay outside review-content');
    const finalArea = panel.indexOf('<div id="final-area" hidden>');
    assert.ok(finalArea > destination, 'final actions follow the destinations');
    assert.match(panel.slice(destination, finalArea), /^<div id="destination-list" hidden><\/div>\s*$/);
    assert.match(panel.slice(finalArea), /^<div id="final-area" hidden>[\s\S]*<\/div>\s*<\/div>\s*<\/section>\s*$/);
  });
  test('move 2: exactly one destination list exists outside the drive panel', () => {
    const html = dlMoveHtml();
    const drive = /<section class="panel drive"[\s\S]*?(?=<section class="panel|<\/main>)/.exec(html);
    assert.ok(drive);
    assert.equal((html.match(/id="destination-list"/g) || []).length, 1);
    assert.doesNotMatch(drive[0], /id="destination-list"/);
  });
  test('move 3: folders stay in the drive panel and files, progress and import move to the files panel', () => {
    const html = dlMoveHtml();
    const drive = /<section class="panel drive"[\s\S]*?(?=<section class="panel|<\/main>)/.exec(html);
    assert.ok(drive);
    assert.ok(drive[0].indexOf('id="folder-list"') >= 0);
    for (const id of ['file-list', 'import-progress', 'import-button'])
      assert.equal(drive[0].indexOf('id="' + id + '"'), -1, id);
    const files = /<section class="panel files"[\s\S]*?(?=<section class="panel|<\/main>)/.exec(html);
    assert.ok(files);
    const positions = ['file-list', 'import-progress', 'import-button']
      .map((id) => files[0].indexOf('id="' + id + '"'));
    assert.ok(positions.every((position) => position >= 0));
    for (let i = 1; i < positions.length; i++) assert.ok(positions[i - 1] < positions[i]);
  });
  const dlPlain = (value) => JSON.parse(JSON.stringify(value));
  function dlItem(id = 'dl_destination') {
    return {destinationSpreadsheetId: id, name: '架空顧客_20260102-0930', createdLabel: '2026/01/02 09:30',
      transactionCount: 3, reviewCount: 1, fileIds: ['dl_source_alpha', 'dl_source_beta']};
  }
  function dlBrowser(responses = {}) {
    const world = browserWorld(Object.assign({webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], otherReviews: []},
      webAppListDestinations: {destinations: [], legacyTransactionCount: 0, unavailableCount: 0}}, responses));
    const state = world.ui.state;
    state.customers = [{customerId: 'dl_customer', customerName: '架空顧客', canImport: true}];
    state.selectedCustomerId = 'dl_customer';
    state.folders = [{folderId: 'dl_card_alpha', folderName: '架空カードアルファ'}, {folderId: 'dl_card_beta', folderName: '架空カードベータ'}];
    world.ui.renderSelection(); return world;
  }
  function dlButtons(world) { return world.ids['destination-list'].querySelectorAll('button'); }
  function dlFinal(id) {
    return {destinationSpreadsheetId: id, headers: [], rows: [], reconciliation: {files: [], totals: {balanced: true}, problems: []}};
  }
  browserAsyncTest('dl 8: folder success loads destinations and switching clears rows before reloading', async () => {
    const world = dlBrowser({webAppListFolder: {defer: true}, webAppListDestinations: {defer: true}});
    const {state} = world.ui;
    assert.equal(world.ids['destination-list'].hidden, true);
    await world.ui.chooseFolder('dl_card_alpha');
    assert.equal(world.calls.filter((call) => call.name === 'webAppListDestinations').length, 0);
    world.pending.find((call) => call.name === 'webAppListFolder').reply({kind: 'FILES', files: []}); await sfFlush();
    assert.match(world.ids['destination-list'].textContent, /読み込み中…/);
    const old = world.pending.find((call) => call.name === 'webAppListDestinations');
    assert.deepEqual(dlPlain(old.args), ['dl_customer', 'dl_card_alpha']);
    old.reply({destinations: [dlItem()], legacyTransactionCount: 0, unavailableCount: 0}); await sfFlush();
    assert.equal(dlButtons(world).length, 1); assert.match(world.ids['destination-list'].textContent, /このカードの転記シート（Excel）/);
    assert.equal(world.ids['destination-list'].querySelectorAll('th').map((node) => node.textContent).join(','), '記帳した日時,件数,操作');
    await world.ui.chooseFolder('dl_card_beta');
    assert.equal(state.destinations, null); assert.equal(dlButtons(world).length, 0);
    assert.doesNotMatch(world.ids['destination-list'].textContent, /2026\/01\/02/);
    world.pending.filter((call) => call.name === 'webAppListFolder').at(-1).reply({kind: 'FILES', files: []}); await sfFlush();
    const next = world.pending.filter((call) => call.name === 'webAppListDestinations').at(-1);
    assert.deepEqual(dlPlain(next.args), ['dl_customer', 'dl_card_beta']);
    next.reply({destinations: [], legacyTransactionCount: 0, unavailableCount: 0}); await sfFlush();
    assert.match(world.ids['destination-list'].textContent, /このカードの取引が書かれた転記シートはまだありません。/);
    await world.ui.chooseCustomer('dl_customer');
    assert.equal(state.destinations, null); assert.equal(world.ids['destination-list'].hidden, true);
  });
  browserAsyncTest('dl 8: loading error empty notes selected rows and busy buttons render', async () => {
    const world = dlBrowser({webAppListDestinations: new Error('架空の一覧失敗')});
    await world.ui.chooseFolder('dl_card_alpha'); await sfFlush();
    const section = world.ids['destination-list']; assert.match(section.textContent, /転記シートを読み込めませんでした/);
    const {state, renderDestinations} = world.ui;
    state.destinationsError = null; state.destinations = []; renderDestinations();
    assert.match(section.textContent, /このカードの取引が書かれた転記シートはまだありません。/);
    state.destinations = [dlItem(), {...dlItem('dl_selected'), reviewCount: 0}];
    state.legacyTransactionCount = 4; state.unavailableDestinationCount = 2;
    state.lastCompletedDestinationSpreadsheetId = 'dl_selected'; renderDestinations();
    assert.match(section.textContent, /3 件（うち要確認 1 件）/);
    assert.match(section.textContent, /この画面より前の取込の取引 4 件は、雛形のシートにあります（ここには出ません）。/);
    assert.match(section.textContent, /確かめられなかった転記シートが 2 枚あります。/);
    assert.match(section.textContent, /選択中/); assert.equal(dlButtons(world).length, 1);
    const rows = section.querySelectorAll('tbody')[0].children;
    assert.equal(rows[1].querySelectorAll('button').length, 0); assert.equal(rows[0].children[0].title, state.destinations[0].name);
    const button = dlButtons(world)[0]; assert.equal(button.type, 'button'); assert.equal(button.className, 'button');
    for (const busy of ['importBusy', 'resolveBusy', 'formatBusy', 'finalLoading']) {
      state[busy] = true; world.ui.updateActionButtons(); assert.equal(dlButtons(world)[0].disabled, true);
      await world.ui.chooseDestination(state.destinations[0]);
      assert.equal(world.calls.filter((call) => call.name === 'webAppFinalReview').length, 0);
      state[busy] = false; world.ui.updateActionButtons(); assert.equal(dlButtons(world)[0].disabled, false);
    }
  });
  browserAsyncTest('dl 8: stale destination success and failure replies cannot replace the current view', async () => {
    const world = dlBrowser({webAppListDestinations: {defer: true}});
    await world.ui.chooseFolder('dl_card_alpha'); await sfFlush(); const {state} = world.ui;
    const old = world.pending.find((call) => call.name === 'webAppListDestinations');
    await world.ui.chooseFolder('dl_card_beta'); await sfFlush();
    const current = world.pending.filter((call) => call.name === 'webAppListDestinations').at(-1);
    current.reply({destinations: [dlItem('dl_current')], legacyTransactionCount: 0, unavailableCount: 0}); await sfFlush();
    old.reply({destinations: [dlItem('dl_stale')], legacyTransactionCount: 8, unavailableCount: 9}); await sfFlush();
    assert.equal(state.destinations[0].destinationSpreadsheetId, 'dl_current');
    assert.equal(state.legacyTransactionCount, 0); assert.equal(state.unavailableDestinationCount, 0);
    for (const change of ['request', 'generation', 'customer']) {
      const customerId = state.selectedCustomerId, generation = state.viewGeneration;
      const first = world.ui.loadDestinations(customerId, state.selectedFolderId, generation); const pending = world.pending.at(-1);
      if (change === 'request') {
        const next = world.ui.loadDestinations(customerId, state.selectedFolderId, generation);
        world.pending.at(-1).reply({destinations: [dlItem('dl_new_request')], legacyTransactionCount: 0, unavailableCount: 0}); await next;
      } else if (change === 'generation') state.viewGeneration += 1;
      else state.selectedCustomerId = 'dl_other_customer';
      const before = dlPlain({rows: state.destinations, error: state.destinationsError, loading: state.loadingDestinations});
      pending.reject(new Error('架空の古い失敗')); await first;
      assert.deepEqual(dlPlain({rows: state.destinations, error: state.destinationsError, loading: state.loadingDestinations}), before);
    }
  });
  browserAsyncTest('dl 9: choosing a sheet opens one final review before enabling its Excel export', async () => {
    const destination = dlItem();
    const world = dlBrowser({webAppListDestinations: {destinations: [destination], legacyTransactionCount: 0, unavailableCount: 0}, webAppFinalReview: {defer: true}});
    await world.ui.chooseFolder('dl_card_alpha'); await sfFlush(); const {state} = world.ui, opened = [];
    world.ui.window.open = (...args) => { opened.push(args); return {}; };
    state.activeImportDestinationSpreadsheetId = 'dl_next_import'; state.finalReviewedFor = 'dl_previous';
    world.ids['excel-status'].textContent = '架空の古い出力表示';
    const choosing = dlButtons(world)[0].fire('click'); await sfFlush();
    const calls = world.calls.filter((call) => call.name === 'webAppFinalReview');
    assert.equal(calls.length, 1); assert.deepEqual(dlPlain(calls[0].args), ['dl_customer', destination.destinationSpreadsheetId, destination.fileIds]);
    assert.equal(state.lastCompletedDestinationSpreadsheetId, destination.destinationSpreadsheetId);
    assert.deepEqual(dlPlain(state.sessionFileIds), destination.fileIds); assert.notEqual(state.sessionFileIds, state.destinations[0].fileIds);
    assert.equal(state.activeImportDestinationSpreadsheetId, 'dl_next_import');
    assert.equal(state.finalReviewedFor, null); assert.equal(world.ids['excel-status'].textContent, '');
    assert.equal(world.ids['excel-button'].disabled, true); world.ids['excel-button'].fire('click'); assert.equal(opened.length, 0);
    world.pending.find((call) => call.name === 'webAppFinalReview').reply(dlFinal(destination.destinationSpreadsheetId));
    await Promise.all(choosing); await sfFlush();
    assert.equal(world.ids['final-panel'].hidden, false); assert.equal(world.ids['excel-button'].disabled, false);
    world.ids['excel-button'].fire('click');
    assert.deepEqual(opened, [['https://docs.google.com/spreadsheets/d/dl_destination/export?format=xlsx', '_blank']]);
  });
  browserAsyncTest('dl 9: failed final review leaves Excel disabled after choosing', async () => {
    const world = dlBrowser({webAppFinalReview: new Error('架空の最終確認失敗')}); world.ui.state.selectedFolderId = 'dl_card_alpha';
    await world.ui.chooseDestination(dlItem());
    assert.equal(world.ui.state.finalReviewedFor, null); assert.equal(world.ids['excel-button'].disabled, true);
    assert.match(world.ids.notice.textContent, /架空の最終確認失敗/);
  });
  // 監査で足した（私の変異 Z5 がすり抜けた）：取込中・最終確認の読込中は、ボタンが
  // 押せない形でも、選ぶ処理そのものが何も変えない。取込の転記先を途中で差し替えない。
  browserAsyncTest('dl 12: choosing a sheet while busy or loading changes nothing', async () => {
    for (const busy of ['importBusy', 'finalLoading']) {
      const world = dlBrowser({}); const {state} = world.ui;
      state.selectedFolderId = 'dl_card_alpha';
      state.lastCompletedDestinationSpreadsheetId = 'dl_current'; state.sessionFileIds = ['dl_current_file'];
      state[busy] = true;
      await world.ui.chooseDestination(dlItem());
      assert.equal(state.lastCompletedDestinationSpreadsheetId, 'dl_current', busy);
      assert.deepEqual(dlPlain(state.sessionFileIds), ['dl_current_file'], busy);
      assert.equal(world.calls.filter((call) => call.name === 'webAppFinalReview').length, 0, busy);
    }
  });
  browserAsyncTest('dl 10: import completion reloads destinations and selects that new sheet', async () => {
    let completed = false;
    const world = dlBrowser({webAppRunImport() {
      completed = true; return {destinationSpreadsheetId: 'dl_imported', done: 1, remaining: 0, fileResults: [{fileId: 'dl_imported_file'}]};
    }, webAppListDestinations() {
      return {destinations: completed ? [dlItem('dl_imported')] : [], legacyTransactionCount: 0, unavailableCount: 0};
    }});
    await world.ui.chooseFolder('dl_card_alpha'); await sfFlush();
    assert.equal(world.calls.filter((call) => call.name === 'webAppListDestinations').length, 1);
    await world.ui.startImport(); await sfFlush();
    assert.equal(world.calls.filter((call) => call.name === 'webAppListDestinations').length, 2);
    assert.equal(world.ui.state.lastCompletedDestinationSpreadsheetId, 'dl_imported');
    assert.deepEqual(dlPlain(world.ui.state.sessionFileIds), ['dl_imported_file']);
    assert.match(world.ids['destination-list'].textContent, /選択中/); assert.equal(dlButtons(world).length, 0);
    assert.equal(world.ids['excel-button'].disabled, true);
  });
  test('dl 11: destination text uses textContent and the sheet name only uses title', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    const body = /function renderDestinations\(\) \{[\s\S]*?(?=\n    (?:async )?function )/.exec(source);
    assert.ok(body, 'renderDestinations が必要');
    assert.doesNotMatch(body[0], /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|innerText|nodeValue/);
    assert.match(body[0], /\.textContent\s*=/); assert.match(body[0], /\.title\s*=\s*destination\.name/);
    assert.match(source, /<section id="other-review-section"[^>]*>[\s\S]*?<\/section>\s*<\/div>\s*<div id="destination-list" hidden><\/div>/);
    const world = dlBrowser(), state = world.ui.state;
    for (const property of ['innerHTML', 'outerHTML', 'innerText']) Object.defineProperty(world.Node.prototype, property, {set() { assert.fail('文字の代入は textContent を使う'); }});
    const literal = '<img src=x onerror="dl_probe()">架空の文字';
    state.selectedFolderId = 'dl_card_alpha'; state.destinations = [{...dlItem(), name: literal, createdLabel: literal, transactionCount: literal, reviewCount: 2}];
    world.ui.renderDestinations(); const section = world.ids['destination-list'];
    assert.equal(section.querySelectorAll('img').length, 0); const cells = section.querySelectorAll('td');
    assert.equal(cells[0].textContent, literal); assert.equal(cells[0].title, literal);
    assert.equal(cells[0].children.length, 1); assert.equal(cells[0].firstChild.tagName, '#TEXT');
    assert.equal(cells[1].textContent, literal + ' 件（うち要確認 2 件）');
  });

  test('fa 1: final actions follow the destinations below the review table', () => {
    const html = dlMoveHtml();
    const reviews = /<section class="panel reviews"[\s\S]*?(?=<section class="panel|<\/main>)/.exec(html);
    assert.ok(reviews);
    const panel = reviews[0];
    const body = panel.indexOf('<div class="panel-body">');
    assert.ok(body >= 0, 'the review panel body exists');
    const content = panel.indexOf('<div id="review-content"');
    assert.ok(content > body);
    let depth = 0, contentEnd = -1;
    for (const tag of panel.slice(content).matchAll(/<\/?div\b[^>]*>/g)) {
      depth += tag[0].startsWith('</') ? -1 : 1;
      if (depth === 0) {
        contentEnd = content + tag.index + tag[0].length;
        break;
      }
    }
    assert.ok(contentEnd >= 0, 'review-content closes');
    const destination = panel.indexOf('<div id="destination-list" hidden></div>');
    const finalArea = panel.indexOf('<div id="final-area" hidden>');
    assert.ok(destination >= 0 && finalArea >= 0);
    assert.ok(destination >= contentEnd, 'destinations follow the closed review content');
    assert.match(panel.slice(contentEnd, destination), /^\s*$/, 'nothing sits between the review content and the destinations');
    assert.ok(finalArea > destination, 'final area follows the destinations');
    assert.match(panel.slice(destination, finalArea), /^<div id="destination-list" hidden><\/div>\s*$/);
    assert.match(panel.slice(finalArea), /^<div id="final-area" hidden>[\s\S]*<\/div>\s*<\/div>\s*<\/section>\s*$/,
      'final area is the last child of the review panel body');
    const area = panel.slice(finalArea);
    const order = ['final-summary', 'final-button', 'excel-button', 'excel-status']
      .map((id) => area.indexOf('id="' + id + '"'));
    assert.ok(order.every((position) => position >= 0), 'all four final elements exist');
    for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] < order[i], 'final area order');
    const resolve = panel.indexOf('id="resolve-button"');
    assert.ok(resolve > content && resolve < contentEnd, 'resolve button stays in the review content');
    const contentHtml = panel.slice(content, contentEnd);
    assert.match(contentHtml, /<div class="action-row">\s*<button id="resolve-button"[^>]*>[^<]*<\/button>\s*<\/div>/,
      'resolve button is alone in its action row');
    assert.doesNotMatch(contentHtml, /id="final-button"|id="excel-button"|id="excel-status"|id="final-summary"/);
    for (const id of ['final-area', 'final-summary', 'final-button', 'excel-button', 'excel-status',
      'resolve-button', 'destination-list'])
      assert.equal((html.match(new RegExp('id="' + id + '"', 'g')) || []).length, 1, id);
  });
  browserAsyncTest('fa 2: final area follows the selected customer while the summary waits for a result', async () => {
    const world = browserWorld({webAppListFolder: {kind: 'FILES', files: []},
      webAppListReviews: {reviews: [], otherReviews: []}});
    world.ui.state.customers = [{customerId: 'fa_customer', customerName: '架空顧客', canImport: true}];
    world.ui.renderSelection();
    assert.equal(world.ids['final-area'].hidden, true);
    assert.equal(world.ids['review-content'].hidden, true);
    await world.ui.chooseCustomer('fa_customer');
    assert.equal(world.ui.state.selectedCustomerId, 'fa_customer');
    assert.equal(world.ids['final-area'].hidden, false);
    assert.equal(world.ids['review-content'].hidden, false);
    assert.equal(world.ids['final-summary'].hidden, true);
  });
  browserAsyncTest('fa 3: final actions keep their enable rules and calls', async () => {
    const world = browserWorld({webAppFinalReview: {destinationSpreadsheetId: 'dest',
      reconciliation: {files: [], totals: {balanced: true}, problems: []}, rows: [], headers: []}});
    const {state} = world.ui;
    state.selectedCustomerId = 'fa_customer';
    world.ui.renderSelection();
    assert.equal(world.ids['final-button'].disabled, true);
    assert.equal(world.ids['excel-button'].disabled, true);
    world.ids['final-button'].fire('click');
    assert.equal(world.calls.filter((call) => call.name === 'webAppFinalReview').length, 0);
    state.lastCompletedDestinationSpreadsheetId = 'dest';
    world.ui.updateActionButtons();
    assert.equal(world.ids['final-button'].disabled, false);
    assert.equal(world.ids['excel-button'].disabled, true);
    const pending = world.ids['final-button'].fire('click')[0];
    await pending;
    assert.equal(world.calls.filter((call) => call.name === 'webAppFinalReview').length, 1);
    assert.equal(world.ids['excel-button'].disabled, false);
    world.ids['excel-button'].fire('click');
    assert.match(world.ids['excel-status'].textContent, /^Excel作成済み /);
  });

  function collWorld(columns = {date: 'B', merchant: 'C', amount: 'E', purpose: 'I'},
    dates = ['2026/12/10', '2026/12/11', '2026/12/12', '2026/12/13', '2026/12/14'],
    fileName = '架空明細.xlsx') {
    const {card} = webWorld();
    const index = (column) => gas.call('detectorColumnIndex_', [column]);
    const header = Array(9).fill('補助');
    for (const [role, label] of Object.entries({date: '利用日', merchant: '店名',
      amount: '利用金額', purpose: '使用用途'})) header[index(columns[role])] = label;
    const rows = [Object.assign(Array(9).fill(''), {0: '架空 太郎 様'}), header,
      ...dates.map((date, i) => {
        const row = Array(9).fill('架空補助');
        row[index(columns.date)] = date; row[index(columns.merchant)] = '架空店舗' + i;
        row[index(columns.amount)] = (i + 1) * 100; row[index(columns.purpose)] = '架空経費';
        return row;
      })];
    gas.stubs.createFile('coll_target', {name: fileName, bytes: Buffer.from('synthetic-coll'),
      xlsxSheets: [{name: '架空明細', values: rows}],
      lastUpdated: new Date(Date.now() - 3600000)});
    card.fileIds.push('coll_target');
    gas.call('registerReview', [{reviewType: 'FORMAT_UNKNOWN', customerId: 'C001',
      customerName: '顧客一', fileId: 'coll_target', fileNameOriginal: fileName}]);
    const answers = {baseFormatId: 'smbc_family_x9', formatId: 'synthetic_layout_x9',
      formatName: '架空形式（9列）', sheetName: '架空明細', headerRow: 2, dataStartRow: 3,
      columns: {...columns, amountFallback: null},
      acknowledgements: {customerSide: true, amountChoice: true}};
    const preview = () => gas.call('webAppPreviewFormat', ['C001', 'card', 'coll_target', answers]);
    const save = (hash) => gas.call('webAppSaveFormat',
      ['C001', 'card', 'coll_target', answers, hash]);
    return {answers, preview, save, sheet: {name: '架空明細', rows}, fileName};
  }
  const collPlain = (value) => JSON.parse(JSON.stringify(value));
  const collStatic = (result) => result.blocking.some((item) =>
    item.code === 'STATIC_COLLISION' && item.detail === 'smbc_family_x9');
  const collSimilar = (result) => result.warnings.some((item) =>
    item.code === 'SIMILAR_FORMAT_LAYOUT_DIFFERS' && item.detail === 'smbc_family_x9');

  test('coll 1: different layout warns and saves as the only resolved format', () => {
    const world = collWorld(), result = world.preview();
    assert.equal(collStatic(result), false);
    assert.equal(collSimilar(result), true);
    assert.deepEqual(collPlain(result.blocking), []);
    assert.equal(result.extraction.count, 5);
    const saved = world.save(result.previewHash);
    assert.equal(saved.saved, true); assert.equal(saved.readback, 'OK');
    const detected = gas.call('detectFormatWith', [defs(), world.sheet, 'xlsx', world.fileName]);
    assert.deepEqual(collPlain(detected.map((item) => item.formatId)), [world.answers.formatId]);
    const verdict = detect({fileType: 'xlsx', fileName: world.fileName, sheets: [world.sheet]});
    assert.equal(verdict.status, 'RESOLVED'); assert.equal(verdict.formatId, world.answers.formatId);
    const loaded = gas.call('loadFormatDefinitions', [{formatId: world.answers.formatId}])[0];
    assert.equal(JSON.stringify(loaded.answers).includes('droppedRules'), false);
  });

  test('coll 2: same layout with unreadable dates remains a static collision', () => {
    const world = collWorld({date: 'A', merchant: 'B', amount: 'C', purpose: 'I'},
      Array(5).fill('abc'));
    for (const date of ['A', 'a']) {
      world.answers.columns.date = date;
      const result = world.preview();
      assert.equal(collStatic(result), true); assert.equal(collSimilar(result), false);
      const saved = world.save(result.previewHash);
      assert.equal(saved.saved, false); assert.equal(collStatic(saved), true);
    }
  });

  test('coll 2b: matching an active format still blocks preview and save', () => {
    const world = collWorld({date: 'A', merchant: 'B', amount: 'C', purpose: 'I'});
    world.answers.baseFormatId = null;
    const result = world.preview();
    assert.ok(result.blocking.some((item) => item.code === 'TARGET_AMBIGUOUS' &&
      item.detail.includes('smbc_family_x9')));
    const saved = world.save(result.previewHash);
    assert.equal(saved.saved, false);
    assert.ok(saved.blocking.some((item) => item.code === 'TARGET_AMBIGUOUS'));
  });

  test('coll 3: changing only the date or only the amount column warns', () => {
    for (const columns of [{date: 'A', merchant: 'B', amount: 'E', purpose: 'I'},
      {date: 'B', merchant: 'D', amount: 'C', purpose: 'I'}]) {
      const result = collWorld(columns).preview();
      assert.equal(collStatic(result), false, JSON.stringify(columns));
      assert.equal(collSimilar(result), true, JSON.stringify(columns));
      assert.deepEqual(collPlain(result.blocking), []);
    }
  });

  test('coll 4: missing answer columns keep the static collision', () => {
    for (const role of ['date', 'amount']) {
      for (const empty of ['', null, undefined, '?']) {
        const world = collWorld(); world.answers.columns[role] = empty;
        const result = world.preview();
        assert.equal(collStatic(result), true, role + ':' + empty);
        assert.equal(collSimilar(result), false);
      }
    }
  });

  test('coll 4b: missing active format columns keep the static collision', () => {
    const world = collWorld(), original = gas.context.formatActiveDefinitions_;
    try {
      for (const role of ['dateColumn', 'amountColumn']) {
        for (const empty of [undefined, null, '', '?']) {
          gas.context.formatActiveDefinitions_ = () => original().map((item) => {
            if (item.formatId !== 'smbc_family_x9') return item;
            const copy = {...item};
            if (empty === undefined) delete copy[role]; else copy[role] = empty;
            return copy;
          });
          const result = world.preview();
          assert.equal(collStatic(result), true, role + ':' + empty);
          assert.equal(collSimilar(result), false);
        }
      }
    } finally { gas.context.formatActiveDefinitions_ = original; }
  });

  test('coll 5: dropped rules return explicit fields and null for absent fields', () => {
    const world = collWorld(), result = world.preview();
    const dropped = result.warnings.find((item) => item.code === 'RULES_NOT_INHERITED');
    assert.deepEqual(collPlain(dropped.detail), [{id: 'deposit', target: 'cell', column: 'B',
      match: 'contains', value: 'ご入金'}, {id: 'member', target: 'cell', column: 'A',
      match: 'contains', value: '様'}]);
    const context = {customerId: 'C001', fileId: 'coll_target', fileName: world.fileName};
    const derived = gas.call('formatDerivedSpec_', [context, {fileType: 'xlsx'}, world.sheet,
      world.answers, {exclusionRule: {rules: [{}]}}, {amountCandidates: []}, null]);
    assert.deepEqual(collPlain(derived.droppedRules),
      [{id: null, target: null, column: null, match: null, value: null}]);
  });

  test('coll 5b: rule warning explains cell rules and accepts legacy IDs', () => {
    const detail = [{id: 'deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'},
      {id: 'other', target: 'cell', column: 'C', match: 'equals', value: '架空'}];
    assert.equal(clientEval(`formatWarningMessage('RULES_NOT_INHERITED',${JSON.stringify(detail)})`),
      '土台の形式の決まり（B 列に「ご入金」を含む行を除く、other の規則）は、列の位置で決めているので、この形式には引き継いでいません。この明細にそういう行があれば、取引として読みます。');
    assert.equal(clientEval("formatWarningMessage('RULES_NOT_INHERITED',['deposit'])"),
      '土台の形式の決まり（deposit の規則）は、列の位置で決めているので、この形式には引き継いでいません。この明細にそういう行があれば、取引として読みます。');
  });

  test('coll 6: full-year dates do not warn about unresolved billing month', () => {
    const result = collWorld().preview();
    assert.equal(result.extraction.year.yearless, 0);
    assert.notEqual(result.extraction.billing.status, 'RESOLVED');
    assert.equal(result.warnings.some((item) => item.code === 'BILLING_MONTH_UNRESOLVED'), false);
  });

  test('coll 6b: unresolved billing month warns with the yearless date count', () => {
    const result = collWorld(undefined, ['12/10', '2026/12/11', '12/12']).preview();
    assert.equal(result.extraction.year.yearless, 2);
    const warning = result.warnings.find((item) => item.code === 'BILLING_MONTH_UNRESOLVED');
    assert.ok(warning); assert.equal(warning.detail, 2);
    assert.equal(clientEval(`formatWarningMessage('BILLING_MONTH_UNRESOLVED',${warning.detail})`),
      '請求年月が読めないので、年の書かれていない利用日（2 行）の年を決められません。');
  });

  test('coll 6c: resolved or absent billing rules do not produce billing warnings', () => {
    const resolved = collWorld(undefined, ['12/10', '12/11'], '架空明細202612.xlsx').preview();
    assert.equal(resolved.extraction.year.yearless, 2);
    assert.equal(resolved.extraction.billing.status, 'RESOLVED');
    assert.equal(resolved.warnings.some((item) => item.code === 'BILLING_MONTH_UNRESOLVED'), false);
    const world = collWorld(undefined, ['12/10', '12/11']); world.answers.baseFormatId = null;
    const absent = world.preview();
    assert.equal(absent.extraction.year.yearless, 2);
    assert.equal(absent.warnings.some((item) => item.code === 'BILLING_MONTH_UNRESOLVED'), false);
  });

  test('coll 7: layout warning uses the preview format name and known warning text', () => {
    const result = collWorld().preview();
    const named = result.formatNames.find((item) => item.formatId === 'smbc_family_x9');
    const message = clientEval(`(state.formatPreview=${JSON.stringify(result)},
      formatWarningMessage('SIMILAR_FORMAT_LAYOUT_DIFFERS','smbc_family_x9'))`);
    assert.equal(message, '登録済みの形式「' + named.formatName + '」と見出し・列数は似ていますが、日付・金額の列の位置が違うので、別の形式として登録します。');
    assert.equal(message.includes('smbc_family_x9'), false);
    for (const code of ['PURPOSE_EMPTY_ROWS', 'CATEGORY_2', 'REVIEW_ROWS',
      'BILLING_MONTH_UNRESOLVED', 'EXCLUDED_ROWS', 'RULES_NOT_INHERITED',
      'FOREIGN_NOT_INHERITED', 'PURPOSE_HEADER_NOT_STANDARD', 'REFERENCE_UNREADABLE',
      'SIMILAR_FORMAT_LAYOUT_DIFFERS']) {
      const detail = code === 'RULES_NOT_INHERITED' ? ['deposit'] : 2;
      const text = clientEval(`formatWarningMessage(${JSON.stringify(code)},${JSON.stringify(detail)})`);
      assert.ok(!text.includes('確認してください：'), code); assert.ok(!text.includes('undefined'), code);
    }
  });

  test('coll 7b: warning names and rule values render literally through textContent', () => {
    const world = mountedFormatWorld(), state = world.ui.state;
    for (const property of ['innerHTML', 'outerHTML', 'innerText'])
      Object.defineProperty(world.Node.prototype, property, {set() { assert.fail('textContent を使う'); }});
    const literal = '<img src=x onerror="coll_probe()">架空の文字';
    state.formatPreview.formatNames = [{formatId: 'synthetic_active', formatName: literal}];
    state.formatPreview.warnings = [{code: 'SIMILAR_FORMAT_LAYOUT_DIFFERS', detail: 'synthetic_active'},
      {code: 'RULES_NOT_INHERITED', detail: [{id: 'synthetic_rule', target: 'cell', column: 'B',
        match: 'contains', value: literal}]}];
    world.ui.renderFormatPanel();
    const body = world.ids['format-body'];
    assert.equal(body.querySelectorAll('img').length, 0);
    assert.ok(body.textContent.includes('登録済みの形式「' + literal + '」'));
    assert.ok(body.textContent.includes('B 列に「' + literal + '」を含む行を除く'));
    assert.ok(body.textContent.includes('請求年月 読めません。年のない日付 0 行のうち'));
  });


};

if (require.main === module && process.argv[2] === '--browser-case') {
  const {GasHarness} = require('./gas-harness');
  const assert = require('node:assert/strict');
  const gas = new GasHarness(); gas.loadProject();
  const cases = [];
  module.exports({test: (name, fn) => {
    if (name === process.argv[3]) cases.push({name, fn});
  }, assert, gas});
  Promise.resolve().then(() => cases[0].fn()).then(() => {
    console.log('CASE_DONE');
  }).catch((error) => {
    console.error(error && error.stack || error); process.exitCode = 1;
  });
}
