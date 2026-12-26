'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
  function browserWorld(responses = {}, options = {}) {
    // 結果だけでは、空の待ち行列で早退した本を、残った本が補えてしまう。
    // Promise.allへ渡す本の寿命を観測し、相手の返事を待っていることも確かめる。
    const promiseGroups = [];
    const RealDate = Date;
    let nowValue = options.now === undefined ? RealDate.now() : Number(options.now);
    class FakeDate extends RealDate {
      constructor(...args) {
        if (args.length) super(...args);
        else super(nowValue);
      }
      static now() { return nowValue; }
    }
    const intervals = new Map();
    const intervalDelays = new Map();
    let nextIntervalId = 1;
    // 保存（`<a download>` の click）と Object URL の記録。
    const savedFiles = [];
    const objectUrls = [];
    const revokedUrls = [];
    let nextObjectUrlId = 1;
    let urlFailure = options.urlFailure === true;
    class ObservedPromise extends Promise {
      static all(values) {
        const settled = values.map(() => false);
        promiseGroups.push(settled);
        values.forEach((value, index) => Promise.resolve(value).then(
          () => { settled[index] = true; }, () => { settled[index] = true; }));
        return super.all(values);
      }
    }
    class Node {
      constructor(tag = 'div') {
        this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null;
        this.listeners = {}; this._text = ''; this._value = ''; this.checked = false;
        this.selected = false; this.files = [];
        this.disabled = false; this.hidden = false; this.className = '';
        this.dataset = {}; this.attributes = {}; this.style = {};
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
      get options() { return this.children.filter((child) => child.tagName === 'OPTION'); }
      get value() {
        if (this.tagName === 'SELECT') {
          const selected = this.children.find((child) =>
            child.tagName === 'OPTION' && child.selected);
          if (selected) return selected.value;
        }
        return this._value;
      }
      set value(value) {
        if (this.tagName === 'SELECT') {
          const text = value === null || value === undefined ? '' : String(value);
          let matched = false;
          this.children.forEach((child) => {
            if (child.tagName === 'OPTION') {
              child.selected = String(child.value) === text;
              if (child.selected) matched = true;
            }
          });
          this._value = matched ? text : '';
          return;
        }
        this._value = value;
      }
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
      click() {
        if (this.tagName === 'A') {
          const entry = objectUrls.find((item) => item.url === this.href);
          savedFiles.push({
            href: this.href, download: this.download, target: this.target,
            attached: this.parentNode === root,
            mimeType: entry ? entry.blob.type : null,
            bytes: entry ? entry.blob.bytes.slice() : null
          });
        }
      }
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
      querySelectorAll(selector) { return root.querySelectorAll(selector); },
      body: root
    };
    const calls = [];
    const pending = [];
    // FileReader は readAsDataURL だけを模す。失敗に切り替えられる（§4.4 の CSV_DECODE）。
    let fileReaderFailure = options.fileReaderFailure === true;
    class FakeFileReader {
      readAsDataURL(file) {
        if (fileReaderFailure) {
          if (typeof this.onerror === 'function') this.onerror({target: this});
          return;
        }
        const base64 = file && file.base64 !== undefined ? String(file.base64) :
          Buffer.from(String(file && file.content !== undefined ? file.content : ''), 'utf8')
            .toString('base64');
        const contentType = file && file.contentType ? String(file.contentType) : 'text/csv';
        this.result = 'data:' + contentType + ';base64,' + base64;
        if (typeof this.onload === 'function') this.onload({target: this});
      }
    }
    // window.open の呼出しを記録し、返す値（null で止められる）を切り替えられるようにする。
    const openedWindows = [];
    let windowOpenResult = options.windowOpenResult === undefined ? {} : options.windowOpenResult;
    const runner = {
      withSuccessHandler(success) { this.success = success; return this; },
      withFailureHandler(failure) { this.failure = failure; return this; }
    };
    for (const name of ['webAppBootstrap', 'webAppListFolder', 'webAppListReviews',
      'webAppFinalReview', 'webAppExplainUnknownFile', 'webAppPreviewFormat',
      'webAppSaveFormat', 'webAppRequeueFormatFiles', 'webAppReturnFileToCustomer',
      'webAppPrepareImport', 'webAppWithdrawFormat', 'webAppRunImport', 'webAppResolveReviews',
      'webAppRecheckCustomerFixFile', 'webAppRegistrationStart', 'webAppRegistrationInspect',
      'webAppRegisterCustomer', 'webAppCreateFreeeExport', 'webAppFreeeCardNamesStart',
      'webAppFreeeCardNamesUploadCsv', 'webAppFreeeCardNamesSave',
      'webAppFreeeCardNamesSaveSubCards',
      'webAppFreeeCardFoldersPreview', 'webAppFreeeCardFoldersRun',
      'webAppCashOverview', 'webAppCashStatus', 'webAppStartCashRun',
      'webAppCashRegistrationInspect', 'webAppRegisterCashReceipts', 'webAppRegisterCashOnly',
      'webAppFreeeBankOverview', 'webAppFreeeBankStart', 'webAppFreeeBankStatus']) {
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
      '    globalThis.__ui = {state, el, startImport, startProgressTimer, TEXT, bootstrap, renderSelection, renderFiles, renderFormatPanel, previewFormat, saveFormat, returnFormatToCustomer, openFormat, chooseFolder, chooseCustomer, loadFinalReview, formatSetBusy, recheckCustomerFix: typeof recheckCustomerFix === "function" ? recheckCustomerFix : null, openSettings, closeSettings, loadRegistrationStart, inspectRegistration, chooseRegistrationFolder, chooseRegistrationStage, chooseRegistrationCustomer, submitRegistration, renderRegistration, registrationCanSubmit, registrationNameProblem, registrationCodeText, createFreeeExport, downloadFreeeExport, resetFreeeExport, chooseDestination, forgetFinalReview, markFinalReviewStale, switchSettingsView, loadFreeeCardStart, onFreeeCardCustomerChanged, renderFreeeCard, freeeCardChanges, freeeCardGroups, freeeCardStatusFor, uploadFreeeCardCsv, saveFreeeCardMappings, openFreeeCardForRegisteredCustomer, freeeCardFailureText, freeeStopText, chooseCashMode, applyViewMode, renderModeSwitch, loadCashOverview, renderCashPanel, startCashRunFromPanel, cashTrackRun, cashPollTick, pollCashStatus, applyCashStatus, renderCashBanner, dismissCashRun, cashResumeFromBootstrap, cashCodeText, cashClock, isMutationBusy, openCashRegistration, onCashRegCustomerChanged, inspectCashRegistration, chooseCashRegistrationFolder, submitCashRegistration, renderCashRegistration, openCashRegistrationForRegisteredCustomer, freeeConfigured, renderFreeeNav, openFreee, closeFreee, loadFreeeOverview, freeeScheduleRefresh, stopFreeeRefresh, renderFreeePanel, freeeCanPlan, freeeCanRun, freeeNewToken, openFreeeDialog, renderFreeeDialog, freeeDialogCount, submitFreeeDialog, closeFreeeDialog, freeeTrack, freeePollTick, applyFreeeStatus, freeeFinish, renderFreeeBanner, dismissFreeeResult, freeeCodeText, freeePhaseText, freeeCustomerLabel, freeeDateTime, freeeClock};');
    class FakeBlob {
      constructor(parts = [], options = {}) {
        this.type = options && options.type ? String(options.type) : '';
        const bytes = [];
        for (const part of Array.isArray(parts) ? parts : [parts]) {
          if (typeof part === 'string') {
            bytes.push(...Buffer.from(part, 'utf8'));
          } else if (part && typeof part.length === 'number') {
            for (let index = 0; index < part.length; index += 1) {
              bytes.push(Number(part[index]) & 0xff);
            }
          }
        }
        this.bytes = bytes;
        this.size = bytes.length;
      }
    }
    function fakeAtob(value) {
      return Buffer.from(String(value), 'base64').toString('binary');
    }
    const URL = {
      createObjectURL(blob) {
        if (urlFailure) throw new Error('URL.createObjectURL failed');
        const url = 'blob:fake-' + (nextObjectUrlId++);
        objectUrls.push({url, blob});
        return url;
      },
      revokeObjectURL(url) {
        if (urlFailure) throw new Error('URL.revokeObjectURL failed');
        revokedUrls.push(String(url));
      }
    };
    const realSetTimeout = setTimeout;
    const sandbox = {document, Promise: ObservedPromise, google: {script: {run: runner}},
      window: {open(...args) {
        openedWindows.push(args);
        return typeof windowOpenResult === 'function' ? windowOpenResult(...args) : windowOpenResult;
      }},
      FileReader: FakeFileReader,
      setTimeout(fn, delay, ...args) {
        const handle = realSetTimeout(fn, delay, ...args);
        if (Number(delay) >= 10000 && handle && typeof handle.unref === 'function') handle.unref();
        return handle;
      }, clearTimeout, setInterval(fn, ms) {
        const id = nextIntervalId++;
        intervals.set(id, fn);
        intervalDelays.set(id, ms);
        return id;
      },
      clearInterval(id) { intervals.delete(id); intervalDelays.delete(id); }, console,
      atob: fakeAtob, Blob: FakeBlob, URL,
      crypto: options.crypto === undefined ? require('node:crypto').webcrypto : options.crypto,
      Date: options.clock === true ? FakeDate : RealDate};
    vm.runInNewContext(script, sandbox);
    // `confirmModal: false` のときは、確かめの窓が画面を塞がない道（showModal が無い）にする。
    if (options.confirmModal === false) ids['confirm-dialog'].showModal = undefined;
    function advance(ms) {
      nowValue += Number(ms) || 0;
      Array.from(intervals.values()).forEach((fn) => fn());
    }
    return {ui: sandbox.__ui, document, calls, pending, ids, root, Node, promiseGroups,
      intervals, intervalDelays, advance, setNow(ms) { nowValue = Number(ms); }, openedWindows,
      savedFiles, objectUrls, revokedUrls, setUrlFailure(value) { urlFailure = value === true; },
      setWindowOpenResult(value) { windowOpenResult = value; },
      setFileReaderFailure(value) { fileReaderFailure = value === true; }};
  }

module.exports = {browserWorld};
