import assert from "node:assert/strict";
import test from "node:test";
import {
  getAllowedExternalHosts,
  isAllowedExternalHost,
  isPublicIpAddress,
  resolvePublicAddress,
} from "./capacitor-android-network-security.mjs";

test("public address filter rejects loopback, private, link-local and reserved IPs", () => {
  for (const address of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.1.1",
    "100.64.0.1", "192.0.2.4", "198.51.100.8", "203.0.113.9", "224.0.0.1",
    "::", "::1", "fc00::1", "fd12::1", "fe80::1", "2001:db8::1", "2002::1",
  ]) assert.equal(isPublicIpAddress(address), false, address);
  assert.equal(isPublicIpAddress("8.8.8.8"), true);
  assert.equal(isPublicIpAddress("2606:4700:4700::1111"), true);
});

test("external proxy hosts are restricted to known services or an explicit host", () => {
  const allowlist = getAllowedExternalHosts({
    VITE_COUCHDB_HOST: "https://couchdb.example.org",
    WORSHIPSYNC_ANDROID_PROXY_ALLOWED_HOSTS: "dev-api.example.net",
  });
  assert.equal(isAllowedExternalHost("project.firebaseio.com", allowlist), true);
  assert.equal(isAllowedExternalHost("identitytoolkit.googleapis.com", allowlist), true);
  assert.equal(isAllowedExternalHost("couchdb.example.org", allowlist), true);
  assert.equal(isAllowedExternalHost("dev-api.example.net", allowlist), true);
  assert.equal(isAllowedExternalHost("firebaseio.com.attacker.invalid", allowlist), false);
  assert.equal(isAllowedExternalHost("127.0.0.1", allowlist), false);
});

test("DNS validation rejects a hostname when any answer is non-public", async () => {
  await assert.rejects(
    resolvePublicAddress("example.test", async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.8", family: 4 },
    ]),
    /exclusively to public IP addresses/,
  );
  assert.deepEqual(
    await resolvePublicAddress("example.test", async () => [
      { address: "8.8.8.8", family: 4 },
    ]),
    { address: "8.8.8.8", family: 4 },
  );
});
