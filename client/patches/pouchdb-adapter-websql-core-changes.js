// Maintained compatibility patch for pouchdb-adapter-websql-core@7.0.0.
// The native Cordova SQLite bridge must page filtered changes before returning
// rows to Capacitor, and must stop before serializing an oversized document.
  api._changes = function (opts) {
    opts = pouchdbUtils.clone(opts);

    if (opts.continuous) {
      var id = api._name + ':' + pouchdbUtils.uuid();
      websqlChanges.addListener(api._name, id, api, opts);
      websqlChanges.notify(api._name);
      return {
        cancel: function () {
          websqlChanges.removeListener(api._name, id);
        }
      };
    }

    var descending = opts.descending;
    opts.since = opts.since && !descending ? opts.since : 0;

    var requestedLimit = 'limit' in opts ? opts.limit : -1;
    if (requestedLimit === 0) requestedLimit = 1;
    var unlimited = requestedLimit < 0 || !isFinite(requestedLimit);
    var pageSize = 4;
    var maxFieldBytes = 1024 * 1024;
    var maxDocumentBytes = 1024 * 1024;
    var results = [];
    var numResults = 0;
    var lastSeq = opts.since || 0;
    var pageCount = 0;
    var completed = false;
    var diagnostics = typeof window !== 'undefined' && window.__worshipSyncNativeSqliteDiagnostics;
    var operationToken = diagnostics && typeof diagnostics.beginChangesQuery === 'function'
      ? diagnostics.beginChangesQuery()
      : null;

    function finish(err) {
      if (completed) return;
      completed = true;
      if (diagnostics && typeof diagnostics.endChangesQuery === 'function') {
        diagnostics.endChangesQuery(operationToken);
      }
      if (err) {
        opts.complete(err);
      } else {
        opts.complete(null, {results: results, last_seq: lastSeq});
      }
    }

    function createOversizedDocumentError() {
      var oversizedError = new Error(
        'Native SQLite changes stopped because a document exceeds the 1 MiB bridge safety limit.'
      );
      oversizedError.name = 'NativeSqliteDocumentTooLargeError';
      oversizedError.code = 'NATIVE_SQLITE_DOCUMENT_TOO_LARGE';
      oversizedError.status = 413;
      return oversizedError;
    }

    function getIncludedAttachmentBytes(doc) {
      if (!opts.attachments || !opts.include_docs || !doc || !doc._attachments) return 0;
      var attachments = doc._attachments;
      var totalBytes = 0;
      var attachmentNames = Object.keys(attachments);
      for (var attachmentIndex = 0; attachmentIndex < attachmentNames.length; attachmentIndex++) {
        var attachment = attachments[attachmentNames[attachmentIndex]];
        var attachmentBytes = attachment && Number(attachment.length);
        if (!isFinite(attachmentBytes) || attachmentBytes < 0) return maxDocumentBytes + 1;
        totalBytes += attachmentBytes;
        if (totalBytes > maxDocumentBytes) return totalBytes;
      }
      return totalBytes;
    }

    function fetchChanges() {
      if (completed) return;
      var remaining = unlimited ? pageSize : requestedLimit - numResults;
      if (remaining <= 0) return finish();
      var pageLimit = Math.min(pageSize, remaining);
      var continueFrom = pageCount > 0 ? lastSeq : (opts.since || 0);
      var criteria = [pageCount > 0 && descending ? 'maxSeq < ?' : 'maxSeq > ?'];
      var sqlArgs = [continueFrom];

      if (opts.doc_ids) {
        criteria.push(DOC_STORE + '.id IN ' + qMarks(opts.doc_ids.length));
        sqlArgs = sqlArgs.concat(opts.doc_ids);
      }

      var orderBy = 'maxSeq ' + (descending ? 'DESC' : 'ASC');
      var metadataBytesSql = 'length(CAST(' + DOC_STORE + '.json AS BLOB))';
      var winningDocBytesSql = 'length(CAST(' + BY_SEQ_STORE + '.json AS BLOB))';
      var documentBytesSql = '(' + metadataBytesSql + ' + ' + winningDocBytesSql + ')';
      var selectStmt =
        'CASE WHEN ' + metadataBytesSql + ' <= ' + maxFieldBytes +
          ' AND ' + documentBytesSql + ' <= ' + maxDocumentBytes + ' THEN ' +
          DOC_STORE + '.json ELSE NULL END AS metadata, ' +
        metadataBytesSql + ' AS metadataBytes, ' +
        DOC_STORE + '.max_seq AS maxSeq, ' +
        'CASE WHEN ' + winningDocBytesSql + ' <= ' + maxFieldBytes +
          ' AND ' + documentBytesSql + ' <= ' + maxDocumentBytes + ' THEN ' +
          BY_SEQ_STORE + '.json ELSE NULL END AS winningDoc, ' +
        winningDocBytesSql + ' AS winningDocBytes, ' +
        BY_SEQ_STORE + '.rev AS winningRev ';
      var from = DOC_STORE + ' JOIN ' + BY_SEQ_STORE;
      var joiner = DOC_STORE + '.id=' + BY_SEQ_STORE + '.doc_id' +
        ' AND ' + DOC_STORE + '.winningseq=' + BY_SEQ_STORE + '.seq';
      var sql = select(selectStmt, from, joiner, criteria, orderBy) + ' LIMIT ' + pageLimit;
      var sqlLimitMatch = /\sLIMIT\s+(\d+)\s*$/i.exec(sql);
      var appliedSqlLimit = sqlLimitMatch ? Number(sqlLimitMatch[1]) : 0;
      var queryStartedAt = Date.now();
      var pageRows = 0;
      var continuePaging = false;
      var reachedLimit = false;
      var pageStartSeq = lastSeq;
      var filter = pouchdbUtils.filterChange(opts);

      db.readTransaction(function (tx) {
        tx.executeSql(sql, sqlArgs, function (tx, result) {
          pageRows = result.rows.length;
          var visibleBytes = 0;
          var oversizedPage = false;
          for (var measureIndex = 0; measureIndex < result.rows.length; measureIndex++) {
            var measuredItem = result.rows.item(measureIndex);
            var measuredMetadataBytes = Number(measuredItem.metadataBytes) || 0;
            var measuredWinningDocBytes = Number(measuredItem.winningDocBytes) || 0;
            var measuredDocumentBytes = measuredMetadataBytes + measuredWinningDocBytes;
            if (measuredMetadataBytes > maxFieldBytes ||
                measuredWinningDocBytes > maxFieldBytes ||
                measuredDocumentBytes > maxDocumentBytes) {
              oversizedPage = true;
            } else {
              visibleBytes += measuredDocumentBytes;
            }
          }
          if (diagnostics && typeof diagnostics.recordChangesPage === 'function') {
            diagnostics.recordChangesPage({
              rowCount: pageRows,
              sqlLimit: appliedSqlLimit,
              approximateBridgeBytes: Math.ceil(visibleBytes * 2) + pageRows * 128,
              durationMs: Math.max(0, Date.now() - queryStartedAt),
              filtered: Boolean(opts.view || opts.filter),
              oversizedDocument: oversizedPage,
            });
          }
          for (var i = 0; i < result.rows.length; i++) {
            var item = result.rows.item(i);
            var metadataBytes = Number(item.metadataBytes) || 0;
            var winningDocBytes = Number(item.winningDocBytes) || 0;
            var documentBytes = metadataBytes + winningDocBytes;
            lastSeq = item.maxSeq;

            if (metadataBytes > maxFieldBytes || winningDocBytes > maxFieldBytes ||
                documentBytes > maxDocumentBytes) {
              finish(createOversizedDocumentError());
              return;
            }

            var metadata = pouchdbJson.safeJsonParse(item.metadata);
            var doc = unstringifyDoc(item.winningDoc, metadata.id, item.winningRev);
            if (documentBytes + getIncludedAttachmentBytes(doc) > maxDocumentBytes) {
              finish(createOversizedDocumentError());
              return;
            }
            var change = opts.processChange(doc, metadata, opts);
            change.seq = item.maxSeq;
            var filtered = filter(change);
            if (typeof filtered === 'object') {
              finish(filtered);
              return;
            }

            if (filtered) {
              numResults++;
              if (opts.return_docs) results.push(change);
              var reportChange = function (changeToReport) {
                return function () { opts.onChange(changeToReport); };
              }(change);
              if (opts.attachments && opts.include_docs) {
                fetchAttachmentsIfNecessary(doc, opts, api, tx, reportChange);
              } else {
                reportChange();
              }
              if (!unlimited && numResults >= requestedLimit) {
                reachedLimit = true;
                break;
              }
            }
          }

          continuePaging = !reachedLimit && pageRows === pageLimit;
        });
      }, function (err) {
        finish(err);
      }, function () {
        if (completed) return;
        if (reachedLimit || !continuePaging) return finish();
        if (lastSeq === pageStartSeq) {
          return finish(new Error('Native SQLite changes pagination did not advance its sequence.'));
        }
        pageCount++;
        fetchChanges();
      });
    }

    fetchChanges();
  };
