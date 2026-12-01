import { getCouchDbTenantRoles } from "./couchDbJwt.js";

export const COUCH_CONTENT_VALIDATOR_ID = "_design/worshipsync_security";
export const COUCH_CONTENT_VALIDATOR_VERSION = 2;

/**
 * Creates the CouchDB query-server function for one canonical tenant DB.
 * This deliberately validates the persisted ID/schema pairing before using
 * client-supplied fields to decide which capability may write a document.
 */
export const createCouchContentValidator = (databaseName) => {
  const roles = getCouchDbTenantRoles(databaseName);
  return `function(newDoc, oldDoc, userCtx) {
    var userRoles = userCtx && userCtx.roles ? userCtx.roles : [];
    if (userRoles.indexOf("_admin") !== -1) return;
    if (userRoles.indexOf(${JSON.stringify(roles.member)}) === -1) {
      throw({unauthorized: "A tenant content role is required."});
    }

    var isFull = userRoles.indexOf(${JSON.stringify(roles.full)}) !== -1;
    var isMusic = userRoles.indexOf(${JSON.stringify(roles.music)}) !== -1;
    if (!isFull && !isMusic) {
      throw({forbidden: "This session is read-only."});
    }

    function isString(value) {
      return typeof value === "string" && value.length > 0;
    }
    function hasPrefix(value, prefix) {
      return value.indexOf(prefix) === 0;
    }
    function uniqueStrings(values) {
      if (!Array.isArray(values)) return false;
      var seen = {};
      for (var i = 0; i < values.length; i += 1) {
        if (!isString(values[i]) || seen["$" + values[i]]) return false;
        seen["$" + values[i]] = true;
      }
      return true;
    }
    function reservedId(id) {
      var exact = ["ItemLists", "allItems", "preferences", "quickLinks",
        "monitorSettings", "mediaRouteFolders", "media-folders",
        "media-library-meta", "services"];
      if (exact.indexOf(id) !== -1) return true;
      var prefixes = ["_", "song-v2:", "media-item:", "media-route-folders:",
        "overlay-history-", "overlay-", "credit-history-", "credit-"];
      for (var i = 0; i < prefixes.length; i += 1) {
        if (hasPrefix(id, prefixes[i])) return true;
      }
      return false;
    }
    function validSongV2(value) {
      if (!isString(value.songId) || Object.prototype.hasOwnProperty.call(value, "type")) return false;
      var encodedSongId = encodeURIComponent(value.songId);
      if (value.docType === "song-v2-root") {
        return value._id === "song-v2:root:" + encodedSongId &&
          value.songSchemaVersion === 2 && isString(value.name) &&
          typeof value.selectedArrangement === "number" &&
          uniqueStrings(value.arrangementIds);
      }
      if (value.docType === "song-v2-arrangement") {
        return isString(value.arrangementId) &&
          value._id === "song-v2:arrangement:" + encodedSongId + ":" + encodeURIComponent(value.arrangementId) &&
          isString(value.name) && Array.isArray(value.formattedLyrics) &&
          Array.isArray(value.songOrder) && uniqueStrings(value.slideIds);
      }
      if (value.docType === "song-v2-slide") {
        return isString(value.arrangementId) && isString(value.id) &&
          value._id === "song-v2:slide:" + encodedSongId + ":" +
            encodeURIComponent(value.arrangementId) + ":" + encodeURIComponent(value.id);
      }
      return false;
    }
    function validSongChildId(id, songId) {
      if (!isString(id) || !isString(songId)) return false;
      var encodedSongId = encodeURIComponent(songId);
      return hasPrefix(id, "song-v2:arrangement:" + encodedSongId + ":") ||
        hasPrefix(id, "song-v2:slide:" + encodedSongId + ":");
    }
    function validSongMaintenance(value) {
      if (!isString(value.songId)) return false;
      var songId = encodeURIComponent(value.songId);
      if (value.docType === "song-v2-cleanup") {
        return isString(value.documentId) && validSongChildId(value.documentId, value.songId) &&
          isString(value.revision) &&
          value._id === "song-v2:cleanup:" + songId + ":" + encodeURIComponent(value.documentId);
      }
      if (value.docType === "song-v2-cleanup-discovery") {
        var arrangementPrefix = "song-v2:arrangement:" + songId + ":";
        var slidePrefix = "song-v2:slide:" + songId + ":";
        if (value._id !== "song-v2:cleanup-discovery:" + songId ||
            !Array.isArray(value.pendingPrefixes) || !value.cursors || typeof value.cursors !== "object" ||
            Array.isArray(value.cursors)) return false;
        var pending = {};
        for (var p = 0; p < value.pendingPrefixes.length; p += 1) {
          var prefix = value.pendingPrefixes[p];
          if ((prefix !== arrangementPrefix && prefix !== slidePrefix) || pending["$" + prefix]) return false;
          pending["$" + prefix] = true;
        }
        var cursorKeys = Object.keys(value.cursors);
        for (var c = 0; c < cursorKeys.length; c += 1) {
          var cursorKey = cursorKeys[c];
          var expected = cursorKey === arrangementPrefix || cursorKey === slidePrefix;
          if (!expected || !isString(value.cursors[cursorKey]) || !hasPrefix(value.cursors[cursorKey], cursorKey)) return false;
        }
        return true;
      }
      if (value.docType === "song-v2-cleanup-quarantine") {
        return isString(value.documentId) && validSongChildId(value.documentId, value.songId) &&
          isString(value.failedRevision) && isString(value.currentRevision) &&
          isString(value.reason) && isString(value.quarantinedAt) &&
          value._id === "song-v2:cleanup-quarantine:" + songId + ":" +
            encodeURIComponent(value.documentId) + ":" + encodeURIComponent(value.failedRevision);
      }
      return false;
    }
    function classify(value) {
      if (!value || typeof value._id !== "string" || value._id.charAt(0) === "_") return "unknown";
      var id = value._id;
      var kind = value.docType;
      if (kind === "unknown" || kind === "allItems" || kind === "media" ||
          kind === "board" || kind === "board-alias" || kind === "board-post") return "unknown";
      if (kind === "song-v2-root" || kind === "song-v2-arrangement" || kind === "song-v2-slide") {
        return validSongV2(value) ? "song" : "unknown";
      }
      if (kind === "song-v2-cleanup" || kind === "song-v2-cleanup-discovery" || kind === "song-v2-cleanup-quarantine") {
        return validSongMaintenance(value) ? "song" : "unknown";
      }
      if (kind === "item" || !kind) {
        if (value.type === "song") return reservedId(id) ? "unknown" : "song";
        if (["free", "bible", "timer", "image"].indexOf(value.type) !== -1) {
          return reservedId(id) ? "unknown" : "item";
        }
        if ((!kind && value.type === "heading") || kind === "heading") {
          return reservedId(id) ? "unknown" : "heading";
        }
        if (!kind && id === "ItemLists") return "itemLists";
        if (!kind && id === "allItems") return "unknown";
        if (!kind && id === "preferences") return "preferences";
        if (!kind && id === "quickLinks") return "quickLinks";
        if (!kind && id === "monitorSettings") return "monitorSettings";
        if (!kind && id === "mediaRouteFolders") return "mediaRouteFolders";
        if (!kind && id === "media-folders") return "mediaFolders";
        if (!kind && id === "media-library-meta") return "mediaLibraryMeta";
        if (!kind && hasPrefix(id, "media-item:")) return "mediaItem";
        if (!kind && hasPrefix(id, "overlay-history-")) return "overlay-history";
        if (!kind && hasPrefix(id, "credit-history-")) return "credit-history";
        if (!kind && hasPrefix(id, "credit-")) return "credit";
        if (!kind && hasPrefix(id, "overlay-")) return "overlay";
        if (!kind && Array.isArray(value.items) && Array.isArray(value.overlays) && id !== "ItemLists") return "itemListDetails";
        return "unknown";
      }
      if (kind === "heading") return (value.type === "heading" || !value.type) && !reservedId(id) ? "heading" : "unknown";
      if (kind === "itemLists") return id === "ItemLists" ? "itemLists" : "unknown";
      if (kind === "itemListDetails") return id !== "ItemLists" && Array.isArray(value.items) && Array.isArray(value.overlays) ? "itemListDetails" : "unknown";
      if (kind === "overlay" || kind === "overlayTemplates" || kind === "overlay-history") return kind;
      if (kind === "preferences") return id === "preferences" ? kind : "unknown";
      if (kind === "quickLinks") return id === "quickLinks" ? kind : "unknown";
      if (kind === "monitorSettings") return id === "monitorSettings" ? kind : "unknown";
      if (kind === "mediaRouteFolders") return id === "mediaRouteFolders" || hasPrefix(id, "media-route-folders:") ? kind : "unknown";
      if (kind === "credits" || kind === "credit" || kind === "credit-history") return kind;
      if (kind === "mediaItem") return hasPrefix(id, "media-item:") ? kind : "unknown";
      if (kind === "mediaFolders") return id === "media-folders" ? kind : "unknown";
      if (kind === "mediaLibraryMeta") return id === "media-library-meta" ? kind : "unknown";
      if (kind === "services") return id === "services" ? kind : "unknown";
      return "unknown";
    }

    if (!newDoc || typeof newDoc._id !== "string") {
      throw({forbidden: "A content document ID is required."});
    }
    var deleting = newDoc._deleted === true;
    if (deleting && (!oldDoc || oldDoc._id !== newDoc._id)) {
      throw({forbidden: "A deletion must match an existing document."});
    }
    if (oldDoc && oldDoc._id !== newDoc._id) {
      throw({forbidden: "A document ID cannot change during an update."});
    }
    var nextKind = classify(deleting ? oldDoc : newDoc);
    var oldKind = oldDoc ? classify(oldDoc) : null;
    if (nextKind === "unknown" || (oldDoc && oldKind === "unknown")) {
      throw({forbidden: "This document type or schema is not approved for direct synchronization."});
    }
    if (oldDoc && oldKind !== nextKind) {
      throw({forbidden: "A document cannot change its content category during an update."});
    }
    if (isMusic && nextKind !== "song") {
      throw({forbidden: "Music access can modify song documents only."});
    }
  }`;
};

export const createCouchContentValidatorDesignDoc = (databaseName, existing = {}) => ({
  ...existing,
  _id: COUCH_CONTENT_VALIDATOR_ID,
  language: "javascript",
  validatorVersion: COUCH_CONTENT_VALIDATOR_VERSION,
  validate_doc_update: createCouchContentValidator(databaseName),
});
