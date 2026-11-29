'use strict';

/**
 * 4.8 ファイル検索。
 *
 * モード1（CSV・Excel・Google スプレッドシートと、それを指すショートカットの未処理検索）と
 * モード2（処理済み変更の再走査）の**Drive側**を担う。
 * モード2の判定そのもの（絞込・変更検出・要確認起票）は`10_RescanManager`で
 * あり、本モジュールはメタ情報の一括取得とハッシュ計算だけを供給する。
 *
 * 登録済み判定の根拠は**恒久ファイルインデックスD列**である（INV-05）。
 * 処理ログはアーカイブ対象なので判定に使わない。
 */

var FILE_INDEX_WIDTH_SCANNER_ = 13;
var DRIVE_FOLDER_MIME_ = 'application/vnd.google-apps.folder';
var driveScannerCallCount_ = 0;

/** 4.37への計上材料。実行単位のDrive呼出回数。 */
function getDriveScannerCallCount() { return driveScannerCallCount_; }
function resetDriveScannerCallCount() { driveScannerCallCount_ = 0; }

/**
 * `Files.list`の1ページ取得。TRANSIENT_DRIVE_ERROR（429/500/503）は
 * 4.38のバックオフ算式で最大3回再試行する。
 */
function driveListPage_(query, pageToken) {
  var lastError = null;
  for (var attempt = 0; attempt <= 3; attempt += 1) {
    if (attempt > 0) {
      Utilities.sleep(computeBackoffMs(attempt));
    }
    try {
      driveScannerCallCount_ += 1;
      return Drive.Files.list({
        q: query,
        pageSize: 100,
        pageToken: pageToken || undefined,
        fields: 'nextPageToken, files(id, name, mimeType, createdTime, modifiedTime, size, headRevisionId, lastModifyingUser(me), shortcutDetails(targetId,targetMimeType))',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        corpora: 'allDrives'
      });
    } catch (error) {
      var code = Number(error && (error.code || (error.details && error.details.code)));
      if (code !== 429 && code !== 500 && code !== 503) throw error;
      lastError = error;
    }
  }
  throw makeCatalogError_('TRANSIENT_DRIVE_ERROR',
    'Drive list failed after retries: ' + (lastError && lastError.message));
}

/** 指す先の編集はショートカットの変更日時に現れないため、別に取得する。 */
function driveShortcutTargetMetadata_(targetId, includeTrashed) {
  var lastError = null;
  for (var attempt = 0; attempt <= 3; attempt += 1) {
    if (attempt > 0) Utilities.sleep(computeBackoffMs(attempt));
    try {
      driveScannerCallCount_ += 1;
      return Drive.Files.get(targetId, {
        fields: 'id,modifiedTime,headRevisionId,lastModifyingUser(me)' + (includeTrashed ? ',trashed' : ''),
        supportsAllDrives: true
      });
    } catch (error) {
      var code = Number(error && (error.code || (error.details && error.details.code)));
      if (code !== 429 && code !== 500 && code !== 503) throw error;
      lastError = error;
    }
  }
  throw makeCatalogError_('TRANSIENT_DRIVE_ERROR',
    'Drive target metadata failed after retries: ' + (lastError && lastError.message));
}

/** 最後に更新したのが、この呼出しをしている本人か。分からなければ false。 */
function driveModifiedByMe_(file) {
  return Boolean(file && file.lastModifyingUser && file.lastModifyingUser.me === true);
}

/**
 * フォルダ名を比べるための形にする。
 * @param {*} name
 * @return {string} NFKC にして、空白（半角・全角・タブ・改行）を全部除いた文字列。null・undefined は ''。
 */
function sourceFolderNameKey_(name) {
  if (name === null || name === undefined) return '';
  return String(name).normalize('NFKC').replace(/[\s　]/g, '');
}

/**
 * 中を読まないフォルダの名前か。
 * @param {*} name
 * @return {boolean}
 */
function isIgnoredSourceFolderName_(name) {
  var key = sourceFolderNameKey_(name);
  if (key === '') return false;
  return IGNORED_SOURCE_FOLDER_NAMES_.some(function(ignored) {
    return sourceFolderNameKey_(ignored) === key;
  });
}

/**
 * フォルダ配下を再帰的に列挙する。循環参照（ショートカット等）に備えて
 * 訪問済みフォルダを記録する。
 * @param {string} folderId
 * @param {{skipIgnoredFolders: (boolean|undefined)}=} options
 *   `skipIgnoredFolders === true` のときだけ、読まない名前のフォルダに入らない。
 * @return {!Array<!Object>} Driveメタ情報の配列
 */
function listFilesRecursively_(folderId, options) {
  var visited = Object.create(null);
  var skipIgnored = Boolean(options) && options.skipIgnoredFolders === true;
  // **ルート直下のファイルにはフォルダ名を与えない**（実装差戻し#33）。
  // そこにあるのは顧客フォルダの名前であってカード名ではない。カード名は
  // 「顧客がカードごとに作った下位フォルダ」の名前にだけ現れる。
  // カードフォルダの中のフォルダにあるファイルも、いちばん上のカードフォルダの
  // 名前をカード名として持つ（すぐ上のフォルダの名前ではない）。
  var queue = [{id: String(folderId), name: null, depth: 0}];
  var found = [];
  while (queue.length) {
    var current = queue.shift();
    if (visited[current.id]) continue;
    visited[current.id] = true;
    var pageToken = null;
    do {
      var page = driveListPage_("'" + current.id + "' in parents and trashed = false", pageToken);
      (page.files || []).forEach(function(file) {
        if (file.mimeType === DRIVE_FOLDER_MIME_) {
          if (skipIgnored && isIgnoredSourceFolderName_(file.name)) return;
          queue.push({id: String(file.id),
            name: current.depth === 0 ? String(file.name || '') : current.name,
            depth: current.depth + 1});
        } else {
          found.push(Object.assign({}, file, {folderName: current.name}));
        }
      });
      pageToken = page.nextPageToken || null;
    } while (pageToken);
  }
  return found;
}

/** 恒久ファイルインデックスを1回読んで行オブジェクトへ写す。 */
function permanentIndexRowsForScan_() {
  return readSheetRows_(permanentFileIndexSheet_(), FILE_INDEX_WIDTH_SCANNER_)
    .filter(function(row) { return String(row.values[0] || '') !== ''; })
    .map(function(row) {
      return permanentIndexRowFromValues_(row.values, row.rowNumber);
    });
}

/** 走査とロック内の判定で、同じ列を同じ型へ写す。 */
function permanentIndexRowFromValues_(values, rowNumber) {
  return {
    fileId: String(values[0]),
    customerId: String(values[1] || ''),
    originalFileName: String(values[2] || ''),
    state: String(values[3] || ''),
    binaryHash: String(values[4] || ''),
    contentHash: String(values[5] || ''),
    hashVersion: String(values[6] || ''),
    fileRevision: String(values[7] || ''),
    fileModifiedTime: values[8] || null,
    targetSheetName: String(values[12] || ''),
    _rowNumber: rowNumber
  };
}

/**
 * モード1：未処理ファイル検索。
 *
 * フィルタ（4.8の表）：取込可能な種類（ショートカットは指す先が Sheets）、内部状態が`DISCOVERED`または
 * 未登録、最終更新から10分以上経過。整列は仕様6.2
 * （`createdTime`昇順→ファイル名→ファイルID）。
 *
 * @param {string} customerId
 * @param {!Object=} options {now: 判定基準時刻（試験用）}
 * @return {!Array<!Object>} Candidate[]
 */
function scanUnprocessedFiles(customerId, options) {
  var customer = getCustomerById(customerId);
  if (!customer) throw new MasterDataError('Unknown customer: ' + customerId);
  var now = options && options.now ? new Date(options.now) : new Date();
  var stableBefore = now.getTime() - 10 * 60 * 1000;
  var waiting = options && Array.isArray(options.waiting) ? options.waiting : null;
  var waitingSeen = Object.create(null);

  var stateByFileId = Object.create(null);
  permanentIndexRowsForScan_().forEach(function(row) {
    stateByFileId[row.fileId] = row.state;
  });

  var candidates = listFilesRecursively_(customer.sourceFolderId, {skipIgnoredFolders: true})
    .filter(function(file) {
      var importable = file.mimeType === DRIVE_SHORTCUT_MIME_ ?
        isImportableDriveFile(file.name, file.mimeType,
          file.shortcutDetails && file.shortcutDetails.targetMimeType) :
        isImportableDriveFile(file.name, file.mimeType);
      if (!importable) return false;
      var state = stateByFileId[String(file.id)];
      if (state !== undefined && state !== FILE_STATE.DISCOVERED) return false;
      if (file.mimeType === DRIVE_SHORTCUT_MIME_) {
        try {
          var target = driveShortcutTargetMetadata_(file.shortcutDetails.targetId, false);
          file.modifiedTime = target.modifiedTime || null;
          file.headRevisionId = target.headRevisionId || null;
          file.lastModifyingUser = target.lastModifyingUser || null;
        } catch (error) {
          // 読めないものも候補に残し、読取で FAILED として利用者へ返す。
          // 最後に更新した人も分からないので、待ちは外さない。
          file.lastModifyingUser = null;
        }
      }
      var modified = file.modifiedTime ? new Date(file.modifiedTime).getTime() : 0;
      if (!isFinite(modified)) return false;
      if (modified <= stableBefore) return true;
      // 最後に更新したのが自分（画面を押した人）なら、待たずに候補へ入れる（§6.2）。
      // 待ちの材料には入れない。
      if (driveModifiedByMe_(file)) return true;
      // 10分の判定だけで外れたもの（取り込める種類・未登録かDISCOVERED）を、
      // 候補の配列には触れずに待ちの材料として集める。読めない時刻は従来どおり
      // 候補に残る（modified === 0 は上の条件で候補）。
      if (waiting && !waitingSeen[String(file.id)]) {
        waitingSeen[String(file.id)] = true;
        waiting.push({
          fileId: String(file.id),
          readyAt: toIso8601(new Date(modified + 10 * 60 * 1000))
        });
      }
      return false;
    })
    .map(function(file) {
      return {
        fileId: String(file.id),
        name: String(file.name || ''),
        mimeType: String(file.mimeType || ''),
        targetId: file.mimeType === DRIVE_SHORTCUT_MIME_ ? file.shortcutDetails.targetId : null,
        createdTime: file.createdTime || null,
        modifiedTime: file.modifiedTime || null,
        size: file.size === undefined ? null : Number(file.size),
        revisionId: file.headRevisionId || null,
        // カード名の取得元（2.1.2.7）。ルート直下なら null。
        folderName: file.folderName || null,
        registered: stateByFileId[String(file.id)] !== undefined
      };
    });

  candidates.sort(function(a, b) {
    var createdA = a.createdTime ? new Date(a.createdTime).getTime() : 0;
    var createdB = b.createdTime ? new Date(b.createdTime).getTime() : 0;
    if (createdA !== createdB) return createdA - createdB;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.fileId < b.fileId ? -1 : (a.fileId > b.fileId ? 1 : 0);
  });

  // 事後条件：同一ファイルを2回含まない。
  var seen = Object.create(null);
  return candidates.filter(function(candidate) {
    if (seen[candidate.fileId]) return false;
    seen[candidate.fileId] = true;
    return true;
  });
}

/**
 * メタ情報の一括取得（INV-25：1件ずつ取得しない）。
 *
 * Drive APIはID集合での絞込クエリを持たないため、対象フォルダ配下を
 * ページングで一括列挙し、メモリ上で要求IDと突合する（4.8 モード2手順3の
 * 「メモリ上で突合する」に対応）。
 *
 * @param {!Array<string>} fileIds
 * @param {!Object} options {folderIds: 列挙対象フォルダID配列（必須）}
 * @return {!Object<string, !Object>} fileId → メタ情報
 */
function getFileMetadataBatch(fileIds, options) {
  if (!options || !Array.isArray(options.folderIds) || !options.folderIds.length) {
    throw new TypeError('getFileMetadataBatch requires options.folderIds to enumerate');
  }
  var wanted = Object.create(null);
  (fileIds || []).forEach(function(id) { wanted[String(id)] = true; });
  var metaById = Object.create(null);
  options.folderIds.forEach(function(folderId) {
    listFilesRecursively_(folderId).forEach(function(file) {
      if (!wanted[String(file.id)]) return;
      if (file.mimeType === DRIVE_SHORTCUT_MIME_) {
        try {
          var target = driveShortcutTargetMetadata_(file.shortcutDetails && file.shortcutDetails.targetId, true);
          if (target.trashed) return;
          file.modifiedTime = target.modifiedTime || null;
          file.headRevisionId = target.headRevisionId || null;
        } catch (error) {
          // 再走査では「ファイルが無い」として扱い、ハッシュ読取で全体を止めない。
          return;
        }
      }
      metaById[String(file.id)] = {
        id: String(file.id),
        name: String(file.name || ''),
        modifiedTime: file.modifiedTime || null,
        revisionId: file.headRevisionId || null,
        size: file.size === undefined ? null : Number(file.size)
      };
    });
  });
  return metaById;
}

/**
 * モード2：処理済みファイル変更の再走査プローブ（読取専用）。
 *
 * 内部状態を遷移させず、リースも取得しない。バイナリハッシュは
 * メタ情報が変化した対象についてのみ計算する（INV-24：`null`は「未取得」で
 * あって「不一致」ではない）。
 *
 * @param {string} customerId
 * @param {!Object=} options {now, hasUnimported}
 * @return {{probes:!Array<!Object>, consideredCount:number,
 *   scannedCount:number, deferredCount:number}}
 */
function scanProcessedFilesForChange(customerId, options) {
  var customer = getCustomerById(customerId);
  if (!customer) throw new MasterDataError('Unknown customer: ' + customerId);
  var opts = options || {};

  var indexRows = permanentIndexRowsForScan_().filter(function(row) {
    return row.customerId === String(customerId);
  });
  var selection = selectRescanTargets(indexRows, {
    now: opts.now,
    hasUnimported: opts.hasUnimported
  });
  var metaById = getFileMetadataBatch(
    selection.targets.map(function(row) { return row.fileId; }),
    {folderIds: [customer.sourceFolderId]}
  );
  var probes = detectRescanChanges(selection.targets, metaById, function(fileId) {
    return currentFileBinaryHash(fileId);
  });
  return {
    probes: probes,
    consideredCount: selection.consideredCount,
    scannedCount: selection.targets.length,
    deferredCount: selection.deferred
  };
}
