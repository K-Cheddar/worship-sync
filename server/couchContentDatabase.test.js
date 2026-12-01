import test from "node:test";
import assert from "node:assert/strict";
import {
  applyWorshipSyncContentDatabaseSecurity,
  ensureNewWorshipSyncContentDatabaseSecure,
  ensureWorshipSyncContentDatabaseForAuthMode,
  ensureWorshipSyncContentDatabase,
  inspectWorshipSyncContentDatabaseSecurity,
  toWorshipSyncContentDbName,
} from "./couchContentDatabase.js";
import { createCouchContentValidatorDesignDoc } from "./couchContentValidator.js";
import { getCouchDbTenantRoles } from "./couchDbJwt.js";

test("toWorshipSyncContentDbName prefixes worship-sync-", () => {
  assert.equal(
    toWorshipSyncContentDbName("church_abc"),
    "worship-sync-church_abc",
  );
});

test("toWorshipSyncContentDbName leaves an already-prefixed name alone", () => {
  assert.equal(
    toWorshipSyncContentDbName("worship-sync-eliathah"),
    "worship-sync-eliathah",
  );
});

test("toWorshipSyncContentDbName matches the client's lowercase database identity", () => {
  assert.equal(toWorshipSyncContentDbName("Eliathah"), "worship-sync-eliathah");
  assert.equal(toWorshipSyncContentDbName("WORSHIP-SYNC-Eliathah"), "worship-sync-eliathah");
});

test("toWorshipSyncContentDbName rejects unsafe keys", () => {
  assert.throws(() => toWorshipSyncContentDbName("../evil"), /Invalid/);
  assert.throws(() => toWorshipSyncContentDbName(""), /Invalid/);
  assert.throws(() => toWorshipSyncContentDbName("has space"), /Invalid/);
});

test("ensureWorshipSyncContentDatabase PUTs the remote database", async () => {
  const calls = [];
  const request = async (options) => {
    calls.push(options);
    return { status: 201, data: { ok: true } };
  };

  const result = await ensureWorshipSyncContentDatabase("church_new", {
    host: "db.example.com",
    user: "admin",
    password: "secret",
    request,
  });

  assert.equal(result.dbName, "worship-sync-church_new");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, "https://db.example.com/worship-sync-church_new");
  assert.match(calls[0].headers.Authorization, /^Basic /);
});

test("ensureWorshipSyncContentDatabase treats 412 as already present", async () => {
  const request = async () => {
    const error = new Error("Precondition Failed");
    error.response = { status: 412, data: { error: "file_exists" } };
    throw error;
  };

  const result = await ensureWorshipSyncContentDatabase("church_existing", {
    host: "db.example.com",
    user: "admin",
    password: "secret",
    request,
  });

  assert.equal(result.dbName, "worship-sync-church_existing");
  assert.equal(result.created, false);
});

test("ensureWorshipSyncContentDatabase fails closed when CouchDB is unset", async () => {
  await assert.rejects(
    () =>
      ensureWorshipSyncContentDatabase("church_x", {
        host: "",
        user: "admin",
        password: "secret",
        request: async () => {
          throw new Error("should not call");
        },
      }),
    /not configured/i,
  );
});

test("new church creation uses scoped provisioning when scoped auth is selected", async () => {
  const name = "worship-sync-church_scoped-create";
  const roles = getCouchDbTenantRoles(name);
  let security = { admins: { names: [], roles: ["_admin"] }, members: { names: [], roles: ["ws:content:provisioning-lock"] } };
  let validator = null;
  const calls = [];
  const request = async (options) => {
    calls.push(options);
    if (options.method === "HEAD") return { status: 404 };
    if (options.url.endsWith("/_node/_local/_config/couchdb/default_security")) {
      return { status: 200, data: "admin_only" };
    }
    if (options.method === "PUT" && options.url.endsWith(`/${name}`)) return { status: 201 };
    if (options.method === "PUT" && options.url.endsWith("/_security")) {
      security = options.data;
      return { status: 200 };
    }
    if (options.method === "GET" && options.url.endsWith("/_security")) return { status: 200, data: security };
    if (options.method === "GET" && options.url.endsWith("/_design/worshipsync_security")) {
      return validator ? { status: 200, data: validator } : { status: 404 };
    }
    if (options.method === "PUT" && options.url.endsWith("/_design/worshipsync_security")) {
      validator = options.data;
      return { status: 201 };
    }
    throw new Error(`Unexpected test request: ${options.method} ${options.url}`);
  };

  const result = await ensureWorshipSyncContentDatabaseForAuthMode("church_scoped-create", {
    authMode: "SCOPED",
    baseUrl: "http://127.0.0.1:5984",
    user: "synthetic-provisioner",
    password: "synthetic-test-secret",
    request,
  });

  assert.equal(result.created, true);
  assert.equal(result.secured, true);
  assert.deepEqual(security.members.roles, [roles.member]);
  assert.ok(calls.some((call) => call.url.endsWith("/_design/worshipsync_security")));
  assert.match(calls[0].headers.Authorization, /^Basic /);
});

test("explicit baseUrl provisions without host or inherited production CouchDB settings", async (t) => {
  const previous = {
    host: process.env.COUCHDB_HOST,
    user: process.env.COUCHDB_PROVISIONER_USER,
    password: process.env.COUCHDB_PROVISIONER_PASSWORD,
  };
  t.after(() => {
    for (const [key, value] of Object.entries({
      COUCHDB_HOST: previous.host,
      COUCHDB_PROVISIONER_USER: previous.user,
      COUCHDB_PROVISIONER_PASSWORD: previous.password,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.COUCHDB_HOST = "production.example.invalid";
  process.env.COUCHDB_PROVISIONER_USER = "production-user";
  process.env.COUCHDB_PROVISIONER_PASSWORD = "production-password";

  const calls = [];
  const request = async (options) => {
    calls.push(options);
    if (options.method === "HEAD") return { status: 404 };
    if (options.url.endsWith("/_node/_local/_config/couchdb/default_security")) {
      return { status: 200, data: "admin_only" };
    }
    if (options.method === "PUT" && options.url.endsWith("/worship-sync-isolated")) return { status: 201 };
    if (options.method === "PUT" && options.url.endsWith("/_security")) return { status: 200 };
    if (options.method === "GET" && options.url.endsWith("/_security")) {
      return { status: 200, data: { admins: { names: [], roles: ["_admin"] }, members: { names: [], roles: [getCouchDbTenantRoles("isolated").member] } } };
    }
    if (options.method === "GET" && options.url.endsWith("/_design/worshipsync_security")) {
      return { status: 200, data: createCouchContentValidatorDesignDoc("worship-sync-isolated") };
    }
    if (options.method === "PUT" && options.url.endsWith("/_design/worshipsync_security")) return { status: 201 };
    throw new Error(`Unexpected test request: ${options.method} ${options.url}`);
  };
  const result = await ensureNewWorshipSyncContentDatabaseSecure("isolated", {
    baseUrl: "http://127.0.0.1:5984",
    user: "synthetic-provisioner",
    password: "synthetic-test-secret",
    request,
  });

  assert.equal(result.created, true);
  assert.ok(calls.every(({ url }) => url.startsWith("http://127.0.0.1:5984/")));
  assert.ok(calls.every(({ headers }) => headers.Authorization === `Basic ${Buffer.from("synthetic-provisioner:synthetic-test-secret").toString("base64")}`));
});

test("explicit baseUrl rejects malformed, credential-bearing, non-HTTPS, and non-loopback HTTP URLs", async () => {
  for (const baseUrl of [
    "not a URL",
    "https://user:pass@db.example.com",
    "https://db.example.com/prefix",
    "http://db.example.com:5984",
    "ftp://127.0.0.1:5984",
  ]) {
    let requests = 0;
    await assert.rejects(
      ensureNewWorshipSyncContentDatabaseSecure("invalid-url", {
        baseUrl,
        user: "synthetic-provisioner",
        password: "synthetic-test-secret",
        request: async () => { requests += 1; return { status: 404 }; },
      }),
      /invalid host|requires HTTPS/i,
      baseUrl,
    );
    assert.equal(requests, 0, `no request should be sent for ${baseUrl}`);
  }
});

test("provisioning stops on redirects before sending later security writes", async () => {
  const calls = [];
  await assert.rejects(
    ensureNewWorshipSyncContentDatabaseSecure("church_redirect", {
      host: "couch.example.com",
      user: "provisioner",
      password: "synthetic-test-secret",
      request: async (options) => {
        calls.push(options);
        return options.method === "HEAD"
          ? { status: 404 }
          : { status: 302, headers: { location: "https://attacker.example/" } };
      },
    }),
    /default_security must be verified/,
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].maxRedirects, 0);
  assert.equal(calls[1].maxRedirects, 0);
  assert.equal(calls.some((call) => call.method === "PUT"), false);
});

test("secure creation requires CouchDB default_security=admin_only before database creation", async () => {
  const calls = [];
  await assert.rejects(
    ensureNewWorshipSyncContentDatabaseSecure("church_new", {
      host: "db.example.com",
      user: "provisioner",
      password: "synthetic-test-secret",
      request: async (options) => {
        calls.push(options);
        if (options.method === "HEAD") return { status: 404 };
        return { status: 200, data: "everyone" };
      },
    }),
    /default_security must be verified as admin_only/,
  );
  assert.equal(calls.some((call) => call.method === "PUT" && call.url.endsWith("/worship-sync-church_new")), false);
});

test("secure creation locks down, installs the validator, grants one tenant role, and verifies it", async () => {
  const name = "worship-sync-church_secure";
  const roles = getCouchDbTenantRoles(name);
  const calls = [];
  let security = { admins: { names: [], roles: ["_admin"] }, members: { names: [], roles: [] } };
  let lockdownSecurity;
  let validator = null;
  const request = async (options) => {
    calls.push({ method: options.method, url: options.url });
    if (options.method === "HEAD") return { status: 404 };
    if (options.url.endsWith("/_config/couchdb/default_security")) return { status: 200, data: "admin_only" };
    if (options.method === "PUT" && options.url.endsWith(`/${name}`)) return { status: 201, data: { ok: true } };
    if (options.method === "PUT" && options.url.endsWith("/_security")) {
      if (options.data.members.roles.includes("ws:content:provisioning-lock")) lockdownSecurity = options.data;
      security = options.data;
      return { status: 200, data: { ok: true } };
    }
    if (options.method === "GET" && options.url.endsWith("/_security")) return { status: 200, data: security };
    if (options.method === "GET" && options.url.endsWith("/_design/worshipsync_security")) return { status: validator ? 200 : 404, data: validator };
    if (options.method === "PUT" && options.url.endsWith("/_design/worshipsync_security")) {
      validator = options.data;
      return { status: 201, data: { ok: true } };
    }
    throw new Error(`Unexpected test request: ${options.method} ${options.url}`);
  };

  const result = await ensureNewWorshipSyncContentDatabaseSecure("church_secure", {
    host: "db.example.com",
    user: "provisioner",
    password: "synthetic-test-secret",
    request,
  });

  assert.equal(result.dbName, name);
  assert.equal(result.created, true);
  assert.equal(result.secured, true);
  assert.deepEqual(lockdownSecurity.members.roles, ["ws:content:provisioning-lock"]);
  assert.deepEqual(security.members.roles, [roles.member]);
  assert.deepEqual(security.admins.roles, ["_admin"]);
  assert.equal(validator.validate_doc_update, createCouchContentValidatorDesignDoc(name).validate_doc_update);
  const relevantOrder = calls
    .filter(({ method, url }) => method === "PUT" && (url.endsWith(`/${name}`) || url.endsWith("/_security") || url.endsWith("/_design/worshipsync_security")))
    .map(({ url }) => url.endsWith(`/${name}`) ? "create" : url.endsWith("/_security") ? "security" : "validator");
  assert.deepEqual(relevantOrder, ["create", "security", "validator", "security"]);
});

test("security inspection identifies existing databases with mismatched tenant membership", async () => {
  const result = await inspectWorshipSyncContentDatabaseSecurity("church_existing", {
    host: "db.example.com",
    user: "provisioner",
    password: "synthetic-test-secret",
    request: async (options) => {
      if (options.url.endsWith("/_security")) {
        return { status: 200, data: { admins: { names: [], roles: ["_admin"] }, members: { names: [], roles: ["wrong-tenant"] } } };
      }
      return { status: 404 };
    },
  });
  assert.equal(result.exists, true);
  assert.equal(result.secured, false);
  assert.equal(result.securityMatches, false);
  assert.equal(result.validatorMatches, false);
});
