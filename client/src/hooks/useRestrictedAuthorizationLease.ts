import { useEffect, useRef, useState } from "react";
import {
  getRestrictedAuthorizationLeaseExpiryLocal,
  hasRestrictedAuthorizationLease,
  isRestrictedAuthorizationLeaseFresh,
  RESTRICTED_AUTHORIZATION_LEASE_EVENT,
  storeRestrictedAuthorizationLease,
  type RestrictedAuthorizationLease,
  type RestrictedAuthorizationScope,
} from "../utils/restrictedAuthorizationLease";

const CHECK_INTERVAL_MS = 10_000;

export const useRestrictedAuthorizationLease = (
  scope: RestrictedAuthorizationScope | null,
  onExpired?: () => void,
) => {
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;
  const capability = scope?.capability || "";
  const churchId = scope?.churchId || "";
  const subjectId = scope?.subjectId || "";
  const [authorizationFresh, setAuthorizationFresh] = useState(() =>
    Boolean(scope && isRestrictedAuthorizationLeaseFresh(scope)));
  const [authorizationLeaseKnown, setAuthorizationLeaseKnown] = useState(() =>
    Boolean(scope && hasRestrictedAuthorizationLease(scope)));

  useEffect(() => {
    if (!capability || !churchId || !subjectId) {
      setAuthorizationFresh(false);
      setAuthorizationLeaseKnown(false);
      return undefined;
    }
    const currentScope: RestrictedAuthorizationScope = {
      capability: capability as RestrictedAuthorizationScope["capability"],
      churchId,
      subjectId,
    };
    let expirationReported = false;
    let expiryTimeout: number | null = null;
    const refresh = () => {
      if (expiryTimeout !== null) window.clearTimeout(expiryTimeout);
      expiryTimeout = null;
      const known = hasRestrictedAuthorizationLease(currentScope);
      const fresh = isRestrictedAuthorizationLeaseFresh(currentScope);
      setAuthorizationLeaseKnown(known);
      setAuthorizationFresh(fresh);
      if (known && !fresh && !expirationReported) {
        expirationReported = true;
        onExpiredRef.current?.();
      } else if (fresh) {
        expirationReported = false;
        const expiresAtLocal = getRestrictedAuthorizationLeaseExpiryLocal(currentScope);
        if (expiresAtLocal !== null) {
          expiryTimeout = window.setTimeout(
            refresh,
            Math.max(0, expiresAtLocal - Date.now()),
          );
        }
      }
    };
    const handleLease = (event: Event) => {
      const detail = (event as CustomEvent<RestrictedAuthorizationLease>).detail;
      if (
        !detail ||
        detail.capability !== currentScope.capability ||
        detail.churchId !== currentScope.churchId
      ) return;
      if (storeRestrictedAuthorizationLease(currentScope, detail)) refresh();
    };
    window.addEventListener(RESTRICTED_AUTHORIZATION_LEASE_EVENT, handleLease);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    const interval = window.setInterval(refresh, CHECK_INTERVAL_MS);
    return () => {
      window.removeEventListener(RESTRICTED_AUTHORIZATION_LEASE_EVENT, handleLease);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(interval);
      if (expiryTimeout !== null) window.clearTimeout(expiryTimeout);
    };
  }, [capability, churchId, subjectId]);

  return { authorizationFresh, authorizationLeaseKnown };
};
