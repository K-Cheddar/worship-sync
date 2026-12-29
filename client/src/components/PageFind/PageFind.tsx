import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { getAppRuntime } from "../../utils/platform";
import { NativePageFind, type NativePageFindResult } from "../../utils/nativePageFind";
import Button from "../Button/Button";
import type { ElectronFindInPageResult } from "../../types/electron";

type PageFindProvider = "electron" | "android-webview" | "ios-wkwebview";

type MatchState = {
  activeMatchOrdinal: number;
  matches: number;
  isSearching: boolean;
};

const EMPTY_MATCH_STATE: MatchState = {
  activeMatchOrdinal: 0,
  matches: 0,
  isSearching: false,
};

let pageFindSequence = 0;

const nextSessionId = (): string => {
  pageFindSequence += 1;
  return `${Date.now()}-${pageFindSequence}`;
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
};

const PageFindBar = ({
  query,
  onQueryChange,
  onPrevious,
  onNext,
  onClose,
  matchState,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  matchState: MatchState;
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const resultLabel = !query.trim()
    ? ""
    : matchState.matches > 0
      ? `${matchState.activeMatchOrdinal || 1} of ${matchState.matches}`
      : matchState.isSearching
        ? "Searching…"
        : "No results";

  return (
    <div
      role="search"
      aria-label="Find on page"
      className="fixed right-2 top-[calc(env(safe-area-inset-top)+0.5rem)] z-[70] flex w-[min(25rem,calc(100vw-1rem))] items-center gap-1 rounded-lg border border-gray-600 bg-gray-900 p-1.5 text-gray-100 shadow-xl md:right-4 md:top-4"
    >
      <Search className="ml-1 size-4 shrink-0 text-gray-400" aria-hidden />
      <input
        ref={inputRef}
        type="search"
        aria-label="Find on page"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (event.shiftKey) onPrevious();
            else onNext();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
        placeholder="Find on page"
        className="h-9 min-w-0 flex-1 bg-transparent px-2 text-base outline-none placeholder:text-gray-400 md:h-8 md:text-sm"
      />
      <span className="min-w-14 px-1 text-center text-xs text-gray-300" aria-live="polite">
        {resultLabel}
      </span>
      <Button
        type="button"
        variant="tertiary"
        svg={ChevronUp}
        iconSize="xs"
        className="max-md:min-h-11 max-md:min-w-11"
        aria-label="Previous match"
        disabled={!query.trim() || matchState.matches === 0}
        onClick={onPrevious}
      />
      <Button
        type="button"
        variant="tertiary"
        svg={ChevronDown}
        iconSize="xs"
        className="max-md:min-h-11 max-md:min-w-11"
        aria-label="Next match"
        disabled={!query.trim() || matchState.matches === 0}
        onClick={onNext}
      />
      <Button
        type="button"
        variant="tertiary"
        svg={X}
        iconSize="xs"
        className="max-md:min-h-11 max-md:min-w-11"
        aria-label="Close find"
        onClick={onClose}
      />
    </div>
  );
};

/** Uses the current platform's page search without changing rendered content. */
export const usePageFind = (resetKey: string | null | undefined) => {
  const runtime = getAppRuntime();
  const [provider, setProvider] = useState<PageFindProvider | null>(() =>
    runtime === "electron" && window.electronAPI?.findInPage ? "electron" : null,
  );
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchState, setMatchState] = useState(EMPTY_MATCH_STATE);
  const sessionIdRef = useRef("");
  const activeQueryRef = useRef("");
  const resetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (runtime !== "capacitor-android" && runtime !== "capacitor-ios") return;
    let active = true;
    void NativePageFind.getCapabilities().then((capabilities) => {
      if (!active) return;
      if (!capabilities.supported) {
        setProvider(null);
        return;
      }
      setProvider(
        capabilities.provider === "android-webview" ||
          capabilities.provider === "ios-wkwebview"
          ? capabilities.provider
          : null,
      );
    }).catch(() => {
      if (active) setProvider(null);
    });
    return () => { active = false; };
  }, [runtime]);

  const stopSession = useCallback((sessionId: string) => {
    if (!sessionId) return;
    if (provider === "electron") {
      void window.electronAPI?.stopFindInPage?.(sessionId);
    } else if (provider === "android-webview") {
      void NativePageFind.clear({ sessionId }).catch(() => undefined);
    }
  }, [provider]);

  const closeFind = useCallback(() => {
    const sessionId = sessionIdRef.current;
    sessionIdRef.current = "";
    activeQueryRef.current = "";
    if (provider === "ios-wkwebview") {
      void NativePageFind.dismissFind().catch(() => undefined);
    } else {
      stopSession(sessionId);
    }
    setIsOpen(false);
    setQuery("");
    setMatchState(EMPTY_MATCH_STATE);
  }, [provider, stopSession]);

  const openFind = useCallback(() => {
    if (!provider) return;
    if (provider === "ios-wkwebview") {
      void NativePageFind.presentFind().catch(() => undefined);
      return;
    }
    setIsOpen(true);
  }, [provider]);

  const startRequest = useCallback((
    searchQuery: string,
    { forward = true, findNext = false }: { forward?: boolean; findNext?: boolean } = {},
  ) => {
    if (activeQueryRef.current !== searchQuery) return;
    const sessionId = nextSessionId();
    sessionIdRef.current = sessionId;
    setMatchState({ activeMatchOrdinal: 0, matches: 0, isSearching: true });
    if (provider === "electron") {
      const request = window.electronAPI?.findInPage?.({
        query: searchQuery,
        sessionId,
        forward,
        findNext,
      });
      void request?.then((accepted) => {
        if (!accepted && sessionIdRef.current === sessionId) {
          setMatchState({ ...EMPTY_MATCH_STATE, isSearching: false });
        }
      }).catch(() => {
        if (sessionIdRef.current === sessionId) {
          setMatchState({ ...EMPTY_MATCH_STATE, isSearching: false });
        }
      });
    } else if (provider === "android-webview") {
      void NativePageFind.find({ query: searchQuery, sessionId }).catch(() => {
        if (sessionIdRef.current === sessionId) {
          setMatchState({ ...EMPTY_MATCH_STATE, isSearching: false });
        }
      });
    }
  }, [provider]);

  useEffect(() => {
    if (!isOpen || (provider !== "electron" && provider !== "android-webview")) return;
    const searchQuery = query.trim();
    if (!searchQuery) {
      stopSession(sessionIdRef.current);
      sessionIdRef.current = "";
      setMatchState(EMPTY_MATCH_STATE);
      return;
    }
    setMatchState({ activeMatchOrdinal: 0, matches: 0, isSearching: true });
    const timer = window.setTimeout(() => startRequest(searchQuery), 100);
    return () => window.clearTimeout(timer);
  }, [isOpen, provider, query, startRequest, stopSession]);

  useEffect(() => {
    if (provider === "electron") {
      return window.electronAPI?.onFindInPageResults?.((result: ElectronFindInPageResult) => {
        if (result.sessionId !== sessionIdRef.current) return;
        setMatchState({
          activeMatchOrdinal: result.activeMatchOrdinal,
          matches: result.matches,
          isSearching: !result.finalUpdate,
        });
      });
    }
    if (provider !== "android-webview") return;
    let active = true;
    let listener: { remove: () => Promise<void> } | null = null;
    void NativePageFind.addListener("results", (result: NativePageFindResult) => {
      if (!active || result.sessionId !== sessionIdRef.current) return;
      setMatchState({
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        isSearching: !result.finalUpdate,
      });
    }).then((handle) => {
      if (active) listener = handle;
      else void handle.remove();
    }).catch(() => undefined);
    return () => {
      active = false;
      void listener?.remove();
    };
  }, [provider]);

  const navigateMatch = useCallback((forward: boolean) => {
    const searchQuery = query.trim();
    if (!searchQuery || activeQueryRef.current !== searchQuery || !provider) return;
    if (provider === "android-webview") {
      const sessionId = sessionIdRef.current;
      if (!sessionId) return;
      setMatchState((current) => {
        if (current.matches <= 0) return current;
        const currentOrdinal = current.activeMatchOrdinal || (forward ? 0 : 1);
        const activeMatchOrdinal =
          ((currentOrdinal - 1 + (forward ? 1 : -1) + current.matches) % current.matches) + 1;
        return { ...current, activeMatchOrdinal, isSearching: false };
      });
      void NativePageFind.findNext({ sessionId, forward }).catch(() => {
        setMatchState((current) => ({ ...current, isSearching: false }));
      });
      return;
    }
    const sessionId = nextSessionId();
    sessionIdRef.current = sessionId;
    setMatchState((current) => ({ ...current, isSearching: true }));
    if (provider === "electron") {
      void window.electronAPI?.findInPage?.({
        query: searchQuery,
        sessionId,
        forward,
        findNext: true,
      });
    } else if (forward) {
      void NativePageFind.findNext();
    } else {
      void NativePageFind.findPrevious();
    }
  }, [provider, query]);

  const changeQuery = useCallback((nextQuery: string) => {
    if (nextQuery === activeQueryRef.current) return;
    const obsoleteSessionId = sessionIdRef.current;
    sessionIdRef.current = "";
    activeQueryRef.current = nextQuery;
    stopSession(obsoleteSessionId);
    setMatchState(EMPTY_MATCH_STATE);
    setQuery(nextQuery);
  }, [stopSession]);

  useEffect(() => {
    if (!provider) return undefined;
    const keydown = (event: KeyboardEvent) => {
      const isFindShortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f";
      if (!isFindShortcut || event.altKey || event.defaultPrevented || isEditableTarget(event.target)) return;
      event.preventDefault();
      openFind();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [openFind, provider]);

  useEffect(() => {
    if (resetKeyRef.current === resetKey) return;
    resetKeyRef.current = resetKey;
    closeFind();
  }, [closeFind, resetKey]);

  useEffect(() => () => {
    const sessionId = sessionIdRef.current;
    if (provider === "ios-wkwebview") void NativePageFind.dismissFind().catch(() => undefined);
    else stopSession(sessionId);
  }, [provider, stopSession]);

  const overlay = isOpen && (provider === "electron" || provider === "android-webview") ? (
    <PageFindBar
      query={query}
      onQueryChange={changeQuery}
      onPrevious={() => navigateMatch(false)}
      onNext={() => navigateMatch(true)}
      onClose={closeFind}
      matchState={matchState}
    />
  ) : null;

  return {
    isSupported: provider !== null,
    provider,
    openFind,
    closeFind,
    overlay,
  };
};
