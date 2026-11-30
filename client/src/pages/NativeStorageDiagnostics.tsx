import { useCallback, useContext, useEffect, useState } from "react";
import { ControllerInfoContext } from "../context/controllerInfo";
import { getAppRuntime } from "../utils/platform";
import {
  getNativePouchDiagnostics,
  type LocalPouchDiagnostic,
} from "../utils/localPouchDatabase";

const formatBytes = (bytes: number) => {
  if (!bytes) return "0 bytes";
  const units = ["bytes", "KB", "MB", "GB"];
  const unit = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / 1024 ** unit).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
};

/** Developer-only view; it reports metadata only and never reads document bodies. */
const NativeStorageDiagnostics = () => {
  const controller = useContext(ControllerInfoContext);
  const [databases, setDatabases] = useState<LocalPouchDiagnostic[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setDatabases(await getNativePouchDiagnostics());
    } catch (diagnosticError) {
      setError(
        diagnosticError instanceof Error
          ? diagnosticError.message
          : "Could not inspect native storage.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <main style={{ maxWidth: 760, margin: "2rem auto", padding: "1rem" }}>
      <h1>Native storage diagnostics</h1>
      <dl>
        <dt>Runtime</dt>
        <dd>{getAppRuntime()}</dd>
        <dt>Network</dt>
        <dd>{navigator.onLine ? "Online" : "Offline"}</dd>
        <dt>Content database</dt>
        <dd>{controller?.db?.name || "Not initialized"}</dd>
        <dt>Content replication</dt>
        <dd>
          {controller?.connectionStatus.status || "Unknown"} · {controller?.dbProgress ?? 0}%
        </dd>
      </dl>
      <button type="button" onClick={() => void refresh()} disabled={loading}>
        {loading ? "Checking…" : "Refresh"}
      </button>
      {error ? <p role="alert">{error}</p> : null}
      <h2>Open local databases</h2>
      {databases.length === 0 && !loading ? <p>No open native databases.</p> : null}
      {databases.map((database) => (
        <section key={database.name}>
          <h3>{database.name}</h3>
          <dl>
            <dt>Adapter</dt>
            <dd>{database.adapter}</dd>
            <dt>Verified backend</dt>
            <dd>{database.verifiedBackend}</dd>
            <dt>Documents</dt>
            <dd>{database.docCount}</dd>
            <dt>SQLite size</dt>
            <dd>{formatBytes(database.storageBytes)}</dd>
            <dt>SQLite tables</dt>
            <dd>{database.sqliteTables.join(", ")}</dd>
          </dl>
        </section>
      ))}
    </main>
  );
};

export default NativeStorageDiagnostics;
