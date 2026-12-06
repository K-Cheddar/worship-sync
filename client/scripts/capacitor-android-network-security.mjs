import dns from "node:dns/promises";
import { isIP } from "node:net";

const DEFAULT_EXTERNAL_HOST_SUFFIXES = [
  "firebaseio.com",
  "firebasedatabase.app",
  "firebaseapp.com",
  "googleapis.com",
  "gstatic.com",
  "google.com",
  "youtube.com",
  "googleusercontent.com",
  "cloudinary.com",
  "mux.com",
  "cloudflarestorage.com",
  "sentry.io",
  "microsoft.com",
  "live.com",
  "msauth.net",
  "msftauth.net",
  "canva.com",
  "spotify.com",
  "genius.com",
  "lrclib.net",
];

const parseIpv4 = (address) => {
  if (isIP(address) !== 4) return null;
  return address.split(".").map(Number);
};

export const isPublicIpv4 = (address) => {
  const octets = parseIpv4(address);
  if (!octets) return false;
  const [first, second, third] = octets;
  if (
    first === 0 || first === 10 || first === 127 || first >= 224 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 0 && third === 0) ||
    (first === 192 && second === 0 && third === 2) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113)
  ) return false;
  return true;
};

const ipv6FirstHextet = (address) => {
  const normalized = address.toLowerCase().split("%")[0];
  if (isIP(normalized) !== 6) return null;
  if (normalized.includes(".")) return null;
  const halves = normalized.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const first = left[0];
  return first ? Number.parseInt(first, 16) : 0;
};

export const isPublicIpAddress = (address) => {
  const family = isIP(address.split("%")[0]);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;
  const normalized = address.toLowerCase().split("%")[0];
  const firstHextet = ipv6FirstHextet(normalized);
  // Permit only global unicast (2000::/3). Reject transition, benchmarking,
  // and documentation ranges that live inside the global prefix.
  if (firstHextet === null || firstHextet < 0x2000 || firstHextet > 0x3fff) return false;
  if (/^2001:0(?::|$)/i.test(normalized) || /^2001:2(?::|$)/i.test(normalized) ||
      /^2001:10(?::|$)/i.test(normalized) || /^2001:db8(?::|$)/i.test(normalized) ||
      /^2002:/i.test(normalized) || /^3fff:/i.test(normalized)) return false;
  return true;
};

export const getAllowedExternalHosts = (env = process.env) => {
  const exactHosts = new Set();
  const suffixes = new Set(DEFAULT_EXTERNAL_HOST_SUFFIXES);
  const configured = String(env.WORSHIPSYNC_ANDROID_PROXY_ALLOWED_HOSTS || "")
    .split(",")
    .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
  for (const host of configured) {
    if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) && !host.includes("..")) {
      exactHosts.add(host);
    }
  }

  const couchDbUrl = String(env.VITE_COUCHDB_HOST || "").trim();
  if (couchDbUrl) {
    try {
      const parsed = new URL(couchDbUrl);
      const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password && isIP(hostname) === 0) {
        exactHosts.add(hostname);
      }
    } catch {
      // An invalid remote URL is rejected by the app's own configuration checks.
    }
  }
  return { exactHosts, suffixes };
};

export const isAllowedExternalHost = (hostname, allowlist = getAllowedExternalHosts()) => {
  const normalized = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!normalized || isIP(normalized) !== 0) return false;
  if (allowlist.exactHosts.has(normalized)) return true;
  return [...allowlist.suffixes].some((suffix) =>
    normalized === suffix || normalized.endsWith(`.${suffix}`),
  );
};

export const resolvePublicAddress = async (hostname, lookup = dns.lookup) => {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  if (!Array.isArray(answers) || answers.length === 0 || answers.some(({ address }) => !isPublicIpAddress(address))) {
    throw new Error("The requested host did not resolve exclusively to public IP addresses.");
  }
  return answers[0];
};
