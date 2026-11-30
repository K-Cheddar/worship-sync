import { getCouchDbTenantRoles } from "./couchDbJwt.js";

export const COUCH_CONTENT_VALIDATOR_ID = "_design/worshipsync_security";
export const COUCH_CONTENT_VALIDATOR_VERSION = 1;

/**
 * Creates the CouchDB query-server function for one canonical tenant DB.
 * Document classification intentionally mirrors the persisted content formats
 * in client/src/types.ts and dbUtils.ts. Unknown and retired aggregate types
 * are rejected so an unreviewed schema cannot acquire write permission.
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

    var doc = newDoc && newDoc._deleted ? oldDoc : newDoc;
    if (!doc || typeof doc._id !== "string" || doc._id.charAt(0) === "_") {
      throw({forbidden: "System and design documents are server-owned."});
    }

    function classify(value) {
      if (!value || typeof value._id !== "string") return "unknown";
      var id = value._id;
      var kind = value.docType;
      if (kind === "unknown" || kind === "allItems" || kind === "media" ||
          kind === "board" || kind === "board-alias" || kind === "board-post") return "unknown";
      if (kind === "song-v2-root" || kind === "song-v2-arrangement" ||
          kind === "song-v2-slide" || kind === "song-v2-cleanup" ||
          kind === "song-v2-cleanup-discovery" || kind === "song-v2-cleanup-quarantine") {
        if (value.type && value.type !== "song") return "unknown";
        return "song";
      }
      if (kind === "item" || !kind) {
        if (value.type === "song") return "song";
        if (["free", "bible", "timer", "image"].indexOf(value.type) !== -1) return "item";
        if (!kind && value.type === "heading") return "heading";
        if (!kind && id === "ItemLists") return "itemLists";
        if (!kind && id === "allItems") return "unknown";
        if (!kind && id === "preferences") return "preferences";
        if (!kind && id === "quickLinks") return "quickLinks";
        if (!kind && id === "monitorSettings") return "monitorSettings";
        if (!kind && id === "mediaRouteFolders") return "mediaRouteFolders";
        if (!kind && id === "media-folders") return "mediaFolders";
        if (!kind && id === "media-library-meta") return "mediaLibraryMeta";
        if (!kind && id.indexOf("media-item:") === 0) return "mediaItem";
        if (!kind && id.indexOf("overlay-history-") === 0) return "overlay-history";
        if (!kind && id.indexOf("credit-history-") === 0) return "credit-history";
        if (!kind && id.indexOf("credit-") === 0) return "credit";
        if (!kind && id.indexOf("overlay-") === 0) return "overlay";
        if (!kind && Array.isArray(value.items) && Array.isArray(value.overlays) && id !== "ItemLists") return "itemListDetails";
        return "unknown";
      }
      if (kind === "heading") return value.type === "heading" || !value.type ? "heading" : "unknown";
      if (kind === "itemLists") return id === "ItemLists" ? "itemLists" : "unknown";
      if (kind === "itemListDetails") return id !== "ItemLists" ? "itemListDetails" : "unknown";
      if (kind === "overlay" || kind === "overlayTemplates" || kind === "overlay-history") return kind;
      if (kind === "preferences") return id === "preferences" ? kind : "unknown";
      if (kind === "quickLinks") return id === "quickLinks" ? kind : "unknown";
      if (kind === "monitorSettings") return id === "monitorSettings" ? kind : "unknown";
      if (kind === "mediaRouteFolders") return id === "mediaRouteFolders" || id.indexOf("media-route-folders:") === 0 ? kind : "unknown";
      if (kind === "credits" || kind === "credit" || kind === "credit-history") return kind;
      if (kind === "mediaItem") return id.indexOf("media-item:") === 0 ? kind : "unknown";
      if (kind === "mediaFolders") return id === "media-folders" ? kind : "unknown";
      if (kind === "mediaLibraryMeta") return id === "media-library-meta" ? kind : "unknown";
      if (kind === "services") return id === "services" ? kind : "unknown";
      return "unknown";
    }

    var newKind = newDoc && newDoc._deleted ? classify(oldDoc) : classify(newDoc);
    if (newKind === "unknown") {
      throw({forbidden: "This document type is not approved for direct synchronization."});
    }
    if (isMusic && newKind !== "song") {
      throw({forbidden: "Music access can modify song documents only."});
    }
    if (isMusic && oldDoc && !newDoc._deleted) {
      var oldKind = classify(oldDoc);
      if (oldKind !== "song") {
        throw({forbidden: "Music access cannot change an unrelated document."});
      }
    }
    if (isMusic && newKind === "song" && newDoc.docType === "item" && newDoc.type !== "song") {
      throw({forbidden: "Music access cannot change the document's item category."});
    }
    if (isMusic && newDoc.docType && newDoc.docType.indexOf("song-v2-cleanup") === 0) {
      if (!newDoc.songId || newDoc._id.indexOf("song-v2:cleanup") !== 0) {
        throw({forbidden: "Invalid song maintenance document."});
      }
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
