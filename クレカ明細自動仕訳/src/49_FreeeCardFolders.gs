'use strict';

/**
 * 勘定科目 CSV のカード候補からカードフォルダを用意する（仕様 1.0 の §4〜§6）。
 *
 * 顧客に見える Drive のフォルダの改名と作成、および freee のカード名の対応を
 * 書く。Drive に対してするのは、明細フォルダ直下のフォルダの改名と直下への
 * フォルダの作成だけ（S1）。ロックは 1 件ごとに取り直し、入れ子にしない（S11）。
 * ログにカード名・フォルダ名・ID を出さない（S12）。
 */

var FREEE_CARD_FOLDERS_MAX_ITEMS_ = 50;          // 1 回に選べる数
var FREEE_CARD_FOLDERS_BUDGET_MS_ = 150000;      // 新しい 1 件を始めてよい時間
var FREEE_CARD_FOLDERS_PLACEHOLDER_ = /^[〇○◯]+カード$/;   // U+3007・U+25CB・U+25EF

/** 初期名のフォルダか（§4.1）。照合の鍵（NFKC・空白なし・英小文字）で見る。 */
function freeeCardFoldersIsPlaceholder_(name) {
  return FREEE_CARD_FOLDERS_PLACEHOLDER_.test(freeeCardNamesNameKey_(name));
}

/**
 * 明細フォルダ直下のフォルダ（§4.1）。ゴミ箱のものと読み飛ばす名前を除く。
 * 並びは `freeeCardNamesCardFolders_` と同じ（名前、同じなら ID）。
 * 例外は外へ投げる。
 */
function freeeCardFoldersLive_(customer) {
  var iterator = DriveApp.getFolderById(customer.sourceFolderId).getFolders();
  var folders = [];
  while (iterator.hasNext()) {
    var folder = iterator.next();
    var folderName = String(folder.getName() || '');
    if (folder.isTrashed() === true) continue;
    if (isIgnoredSourceFolderName_(folderName)) continue;
    folders.push({
      folder: folder,
      folderId: String(folder.getId()),
      folderName: folderName,
      folderKey: freeeCardNamesFolderKey_(folderName),
      nameKey: freeeCardNamesNameKey_(folderName)
    });
  }
  folders.sort(function(left, right) {
    if (left.folderName !== right.folderName) return left.folderName < right.folderName ? -1 : 1;
    return left.folderId < right.folderId ? -1 : (left.folderId > right.folderId ? 1 : 0);
  });
  return folders;
}

/**
 * 中のファイルの状態（§15.1-3）。`EMPTY`・`HAS_FILES`・`UNKNOWN`（例外・
 * 深さの上限）を返す。ゴミ箱のファイルも、読み飛ばす名前のフォルダの中も
 * 数える（安全側）。訪ねた ID を覚えて輪を避ける。
 */
function freeeCardFoldersContentState_(folder) {
  try {
    var queue = [{folder: folder, depth: 0}];
    var visited = Object.create(null);
    while (queue.length) {
      var current = queue.shift();
      if (current.folder && typeof current.folder.getId === 'function') {
        var currentId = String(current.folder.getId());
        if (visited[currentId]) continue;
        visited[currentId] = true;
      }
      var files = current.folder.getFiles();
      while (files.hasNext()) {
        var file = files.next();
        if (file) return 'HAS_FILES';
      }
      if (typeof current.folder.getFolders !== 'function') continue;
      var folderIterator = current.folder.getFolders();
      var children = [];
      while (folderIterator.hasNext()) children.push(folderIterator.next());
      if (!children.length) continue;
      if (current.depth >= SOURCE_FOLDER_MAX_DEPTH_) return 'UNKNOWN';
      for (var index = 0; index < children.length; index += 1) {
        queue.push({folder: children[index], depth: current.depth + 1});
      }
    }
    return 'EMPTY';
  } catch (error) {
    return 'UNKNOWN';
  }
}

/**
 * 中のどの深さにもファイルが無いか（§4.1）。計画はこれを使う（§15.1-3）。
 */
function freeeCardFoldersHasNoFiles_(folder) {
  return freeeCardFoldersContentState_(folder) === 'EMPTY';
}

/**
 * 選ばれた勘定科目名を確かめる（§4.2）。候補の順に並べ直して返す。
 */
function freeeCardFoldersParseNames_(accountNames, candidates) {
  if (!Array.isArray(accountNames) || accountNames.length < 1 ||
      accountNames.length > FREEE_CARD_FOLDERS_MAX_ITEMS_) {
    return {ok: false, code: 'SELECTION_INVALID'};
  }
  var list = Array.isArray(candidates) ? candidates : [];
  var seen = Object.create(null);
  for (var index = 0; index < accountNames.length; index += 1) {
    var name = accountNames[index];
    if (typeof name !== 'string') return {ok: false, code: 'SELECTION_INVALID'};
    if (seen[name]) return {ok: false, code: 'SELECTION_INVALID'};
    seen[name] = true;
    if (list.indexOf(name) < 0) return {ok: false, code: 'SELECTION_INVALID'};
  }
  var ordered = [];
  for (var order = 0; order < list.length; order += 1) {
    if (seen[list[order]]) ordered.push(list[order]);
  }
  return {ok: true, names: ordered};
}

/**
 * 計画（§4.3）。読むだけ。
 * @return {{items: !Array<!Object>, renameCount: number, createCount: number,
 *   skipCount: number, placeholdersLeft: number, token: string}}
 */
function freeeCardFoldersPlan_(customer, row, names) {
  var live = freeeCardFoldersLive_(customer);
  var candidates = Array.isArray(row && row.candidates) ? row.candidates : [];
  var hasSubCards = Boolean(row && Array.isArray(row.subCards) && row.subCards.length > 0);
  var keyCounts = Object.create(null);
  candidates.forEach(function(name) {
    var key = freeeCardNamesNameKey_(freeeCardFolderNameFor_(row, name));
    keyCounts[key] = (keyCounts[key] || 0) + 1;
  });

  var placeholders = live.filter(function(entry) {
    return freeeCardFoldersIsPlaceholder_(entry.folderName);
  });
  var placeholderCursor = 0;

  function nextEmptyPlaceholder() {
    while (placeholderCursor < placeholders.length) {
      var entry = placeholders[placeholderCursor];
      placeholderCursor += 1;
      if (freeeCardFoldersHasNoFiles_(entry.folder)) return entry;
    }
    return null;
  }

  var items = [];
  var renameCount = 0;
  var createCount = 0;
  var skipCount = 0;

  (Array.isArray(names) ? names : []).forEach(function(name) {
    var newFolderName = freeeCardFolderNameFor_(row, name);
    var key = freeeCardNamesNameKey_(newFolderName);
    var item = {accountName: name, newFolderName: newFolderName,
      action: null, folderId: null, folderName: null, reason: null};
    item.includeNewFolderName = hasSubCards || newFolderName !== name;
    if ((keyCounts[key] || 0) >= 2) {
      item.action = 'SKIP';
      item.reason = 'AMBIGUOUS_NAME';
    } else if (freeeCardFoldersIsPlaceholder_(newFolderName) ||
        isIgnoredSourceFolderName_(newFolderName)) {
      item.action = 'SKIP';
      item.reason = 'NAME_UNUSABLE';
    } else {
      var existing = null;
      for (var index = 0; index < live.length; index += 1) {
        if (live[index].nameKey === key) {
          existing = live[index];
          break;
        }
      }
      if (existing) {
        item.action = 'SKIP';
        item.reason = 'FOLDER_EXISTS';
      } else {
        var mapped = null;
        for (var scan = 0; scan < live.length; scan += 1) {
          if (freeeCardNamesHasOwn_(row.mappings, live[scan].folderKey) &&
              String(row.mappings[live[scan].folderKey]) === name) {
            mapped = live[scan];
            break;
          }
        }
        if (mapped) {
          item.action = 'SKIP';
          item.reason = 'MAPPED_ELSEWHERE';
          item.folderName = mapped.folderName;
        } else {
          var placeholder = nextEmptyPlaceholder();
          if (placeholder) {
            item.action = 'RENAME';
            item.folderId = placeholder.folderId;
            item.folderName = placeholder.folderName;
            renameCount += 1;
          } else {
            item.action = 'CREATE';
            createCount += 1;
          }
        }
      }
    }
    if (item.action === 'SKIP') skipCount += 1;
    items.push(item);
  });

  var token = sha256Hex(utf8Bytes(JSON.stringify([
    String(customer.customerId),
    String(customer.sourceFolderId),
    row.version,
    items.map(function(item) {
      return [item.accountName, item.newFolderName, item.action, item.folderId, item.reason];
    })
  ])));

  return {
    items: items,
    renameCount: renameCount,
    createCount: createCount,
    skipCount: skipCount,
    placeholdersLeft: placeholders.length - renameCount,
    token: token
  };
}

/** 画面へ返す 1 件（`folderId` を外す）。 */
function freeeCardFoldersPublicItem_(item) {
  var result = {
    accountName: item.accountName,
    action: item.action,
    folderName: item.folderName,
    reason: item.reason
  };
  if (item.includeNewFolderName || item.newFolderName !== item.accountName) {
    result.newFolderName = item.newFolderName;
  }
  return result;
}

/** ログはコードと件数だけ（S12）。 */
function freeeCardFoldersLog_(payload) {
  try {
    Logger.log('FREEE_CARD_FOLDERS ' + JSON.stringify(payload));
  } catch (ignored) {
    // ログで例外が出ても外へ出さない
  }
}

/**
 * 下見（§5）。ロックは取らない。何も書かない（S6）。
 */
function freeeCardFoldersPreview_(auth, customer, accountNames, expectedVersion) {
  if (!freeeCardNamesVersionOk_(expectedVersion, 1)) {
    return {ok: false, code: 'STALE'};
  }
  var row = freeeCardNamesRowFor_(customer.customerId);
  if (!row) return {ok: false, code: 'NO_CSV'};
  if (row.version !== expectedVersion) return {ok: false, code: 'STALE'};
  var parsed = freeeCardFoldersParseNames_(accountNames, row.candidates);
  if (!parsed.ok) return parsed;
  var plan = freeeCardFoldersPlan_(customer, row, parsed.names);
  var items = plan.items.map(freeeCardFoldersPublicItem_);
  if (plan.renameCount + plan.createCount === 0) {
    return {ok: false, code: 'NOTHING_TO_DO', detail: {items: items}};
  }
  return {
    ok: true,
    version: row.version,
    token: plan.token,
    renameCount: plan.renameCount,
    createCount: plan.createCount,
    skipCount: plan.skipCount,
    placeholdersLeft: plan.placeholdersLeft,
    items: items
  };
}

/**
 * 実行（§6）。
 */
function freeeCardFoldersRun_(auth, customer, accountNames, expectedVersion, token) {
  var startedAt = apiClockNow_();
  var customerId = String(customer.customerId);

  // §5 の 1〜4 をもう一度行う。
  if (!freeeCardNamesVersionOk_(expectedVersion, 1)) {
    return {ok: false, code: 'STALE'};
  }
  var row = freeeCardNamesRowFor_(customerId);
  if (!row) return {ok: false, code: 'NO_CSV'};
  if (row.version !== expectedVersion) return {ok: false, code: 'STALE'};
  var parsed = freeeCardFoldersParseNames_(accountNames, row.candidates);
  if (!parsed.ok) return parsed;
  var plan = freeeCardFoldersPlan_(customer, row, parsed.names);
  if (plan.renameCount + plan.createCount === 0) {
    return {
      ok: false,
      code: 'NOTHING_TO_DO',
      detail: {items: plan.items.map(freeeCardFoldersPublicItem_)}
    };
  }
  if (typeof token !== 'string' || token !== plan.token) {
    return {ok: false, code: 'CHANGED_SINCE_PREVIEW'};
  }

  var actor = auth && auth.userEmail ? String(auth.userEmail) : '';

  // §6 の 2: 始めの監査。書けなければ Drive を変えない（S7）。
  var startBefore = {
    version: row.version,
    items: plan.items.filter(function(item) {
      return item.action === 'RENAME';
    }).map(function(item) {
      var entry = {folderId: item.folderId, folderName: item.folderName};
      if (item.includeNewFolderName) entry.newFolderName = item.newFolderName;
      return entry;
    })
  };
  var startAfter = {
    phase: 'START',
    items: plan.items.filter(function(item) {
      return item.action === 'RENAME' || item.action === 'CREATE';
    }).map(function(item) {
      var entry = {accountName: item.accountName, action: item.action, folderId: item.folderId};
      if (item.includeNewFolderName) entry.newFolderName = item.newFolderName;
      return entry;
    })
  };
  var startOutcome = withScriptLock_(function() {
    var current = freeeCardNamesRowFor_(customerId);
    if (!current || current.version !== row.version) return {ok: false, code: 'STALE'};
    try {
      appendAuditRowsUnlocked_([{
        type: 'FREEE_CARD_FOLDERS',
        actor: actor,
        targetType: 'CUSTOMER',
        targetId: customerId,
        customerId: customerId,
        before: startBefore,
        after: startAfter,
        reason: 'WEBAPP'
      }]);
      SpreadsheetApp.flush();
    } catch (auditError) {
      throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED',
        auditError && auditError.message ? auditError.message : String(auditError));
    }
    return {ok: true};
  });
  if (startOutcome && startOutcome.ok === false) return startOutcome;

  // §6 の 3: 1 件ずつ、ロックをその都度取る（S11）。
  var results = plan.items.map(function(item) {
    if (item.action === 'SKIP') {
      return {
        accountName: item.accountName, action: item.action, folderName: item.folderName,
        status: 'SKIPPED', reason: item.reason, folderId: null
      };
    }
    return {
      accountName: item.accountName, action: item.action, folderName: item.folderName,
      status: null, reason: null, folderId: item.folderId
    };
  });

  for (var index = 0; index < plan.items.length; index += 1) {
    var item = plan.items[index];
    if (item.action !== 'RENAME' && item.action !== 'CREATE') continue;
    if (apiClockNow_() - startedAt > FREEE_CARD_FOLDERS_BUDGET_MS_) {
      for (var rest = index; rest < plan.items.length; rest += 1) {
        if (results[rest].status === null) {
          results[rest].status = 'NOT_DONE';
          results[rest].reason = 'TIME_BUDGET';
        }
      }
      break;
    }
    var applied;
    try {
      applied = withScriptLock_(function() {
        return freeeCardFoldersApplyItem_(customer, item);
      });
    } catch (error) {
      results[index].status = 'FAILED';
      results[index].reason = error && error.code === 'LEASE_CONFLICT' ? 'LOCK_BUSY' : 'DRIVE_ERROR';
      freeeCardFoldersLog_({event: 'ITEM_FAILED', action: item.action,
        code: results[index].reason});
      for (var stopped = index + 1; stopped < plan.items.length; stopped += 1) {
        if (results[stopped].status === null) {
          results[stopped].status = 'NOT_DONE';
          results[stopped].reason = 'STOPPED';
        }
      }
      break;
    }
    results[index].status = applied && applied.status ? applied.status : 'FAILED';
    results[index].reason = applied && applied.reason ? applied.reason : null;
    if (applied && applied.folderId !== undefined) {
      results[index].folderId = applied.folderId;
    }
  }

  // §6 の 4: 対応の保存はロックの外で 1 回だけ。例外は外へ投げない。
  var doneItems = [];
  plan.items.forEach(function(item, position) {
    if (results[position].status === 'DONE') doneItems.push(item);
  });
  var mapping;
  if (!doneItems.length) {
    mapping = {status: 'NONE'};
  } else {
    var changes = doneItems.map(function(item) {
      return {folderName: item.newFolderName, accountName: item.accountName};
    });
    try {
      var saved = freeeCardNamesSave_(auth, customer, changes, expectedVersion);
      if (saved && saved.ok === true) {
        mapping = {status: 'SAVED', changed: saved.changed};
      } else {
        mapping = {status: 'FAILED', code: saved && saved.code ? String(saved.code) : 'SAVE_FAILED'};
      }
    } catch (saveError) {
      mapping = {status: 'FAILED',
        code: saveError && saveError.code ? String(saveError.code) : 'SAVE_FAILED'};
    }
  }

  // §6 の 5: 終わりの監査。書けなければ投げずに auditIncomplete。
  var auditIncomplete = false;
  var endItems = plan.items.map(function(item, position) {
    var entry = {
      accountName: item.accountName,
      action: item.action,
      folderId: results[position].folderId,
      status: results[position].status,
      reason: results[position].reason
    };
    if (item.includeNewFolderName) entry.newFolderName = item.newFolderName;
    return entry;
  });
  try {
    withScriptLock_(function() {
      try {
        appendAuditRowsUnlocked_([{
          type: 'FREEE_CARD_FOLDERS',
          actor: actor,
          targetType: 'CUSTOMER',
          targetId: customerId,
          customerId: customerId,
          before: '',
          after: {phase: 'END', items: endItems, mapping: mapping},
          reason: 'WEBAPP'
        }]);
        SpreadsheetApp.flush();
      } catch (ignored) {
        auditIncomplete = true;
      }
    });
  } catch (lockError) {
    auditIncomplete = true;
  }

  var failedRename = 0;
  var outItems = plan.items.map(function(item, position) {
    if (item.action === 'RENAME' && results[position].status !== 'DONE') failedRename += 1;
    var entry = {
      accountName: item.accountName,
      action: item.action,
      status: results[position].status,
      reason: results[position].reason === undefined ? null : results[position].reason,
      folderName: item.folderName
    };
    if (item.includeNewFolderName) entry.newFolderName = item.newFolderName;
    return entry;
  });

  var doneCount = 0;
  var failedCount = 0;
  var skippedCount = 0;
  results.forEach(function(result) {
    if (result.status === 'DONE') doneCount += 1;
    else if (result.status === 'SKIPPED') skippedCount += 1;
    else failedCount += 1;
  });
  freeeCardFoldersLog_({
    event: 'RUN', ok: true, done: doneCount, failed: failedCount, skipped: skippedCount,
    mapping: mapping && mapping.status ? mapping.status : 'NONE',
    auditIncomplete: Boolean(auditIncomplete)
  });

  return {
    ok: true,
    items: outItems,
    mapping: mapping,
    placeholdersLeft: plan.placeholdersLeft + failedRename,
    auditIncomplete: auditIncomplete
  };
}

/**
 * 1 件の適用（§6.1）。ロックの中で呼ぶ。
 * @return {{status: string, reason: (string|null), folderId: (string|null)}}
 */
function freeeCardFoldersApplyItem_(customer, item) {
  var accountKey = freeeCardNamesNameKey_(item.newFolderName);
  var live = freeeCardFoldersLive_(customer);
  for (var index = 0; index < live.length; index += 1) {
    if (live[index].nameKey === accountKey) {
      return {status: 'SKIPPED', reason: 'FOLDER_EXISTS',
        folderId: item.folderId === undefined ? null : item.folderId};
    }
  }

  if (item.action === 'RENAME') {
    var target = null;
    for (var scan = 0; scan < live.length; scan += 1) {
      if (live[scan].folderId === item.folderId) {
        target = live[scan];
        break;
      }
    }
    if (!target || !freeeCardFoldersIsPlaceholder_(target.folderName)) {
      return {status: 'SKIPPED', reason: 'TARGET_CHANGED', folderId: item.folderId};
    }
    var beforeState = freeeCardFoldersContentState_(target.folder);
    if (beforeState === 'HAS_FILES') {
      return {status: 'SKIPPED', reason: 'NOT_EMPTY', folderId: item.folderId};
    }
    if (beforeState === 'UNKNOWN') {
      return {status: 'SKIPPED', reason: 'CHECK_FAILED', folderId: item.folderId};
    }
    // 空の確かめの後、改名の直前に名前とゴミ箱をもう一度見る（§15.1-1）。
    var fresh = DriveApp.getFolderById(item.folderId);
    if (fresh.isTrashed() === true ||
        !freeeCardFoldersIsPlaceholder_(String(fresh.getName() || ''))) {
      return {status: 'SKIPPED', reason: 'TARGET_CHANGED', folderId: item.folderId};
    }
    fresh.setName(item.newFolderName);
    var renamed = DriveApp.getFolderById(item.folderId);
    if (String(renamed.getName()) !== String(item.newFolderName)) {
      return {status: 'FAILED', reason: 'VERIFY_FAILED', folderId: item.folderId};
    }
    var afterState = freeeCardFoldersContentState_(renamed);
    if (afterState === 'HAS_FILES') {
      return {status: 'FAILED', reason: 'FILLED_DURING_RENAME', folderId: item.folderId};
    }
    if (afterState === 'UNKNOWN') {
      return {status: 'FAILED', reason: 'CHECK_FAILED', folderId: item.folderId};
    }
    return {status: 'DONE', reason: null, folderId: item.folderId};
  }

  if (item.action === 'CREATE') {
    var parent = DriveApp.getFolderById(customer.sourceFolderId);
    var created = parent.createFolder(item.newFolderName);
    var createdId = String(created.getId());
    var readBack = DriveApp.getFolderById(createdId);
    if (String(readBack.getName()) !== String(item.newFolderName)) {
      return {status: 'FAILED', reason: 'VERIFY_FAILED', folderId: createdId};
    }
    return {status: 'DONE', reason: null, folderId: createdId};
  }

  return {status: 'FAILED', reason: 'DRIVE_ERROR', folderId: null};
}
