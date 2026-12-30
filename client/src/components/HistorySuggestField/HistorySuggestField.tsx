import { useCallback, useRef, useState } from "react";
import TextArea from "../TextArea/TextArea";
import Input from "../Input/Input";
import Button from "../Button/Button";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/Popover";
import { X } from "lucide-react";
import { cn } from "../../utils/cnHelper";

const HISTORY_SORT = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "base" });
const MAX_SUGGESTIONS = 10;

/** Lower rank = better match for the active query. */
function getSuggestionMatchRank(value: string, query: string): number {
  const lower = value.toLowerCase();
  const q = query.toLowerCase();
  if (lower.startsWith(q)) return 0;
  const wordPrefix = lower
    .split(/\s+/)
    .some((word) => word.startsWith(q));
  if (wordPrefix) return 1;
  const index = lower.indexOf(q);
  return index >= 0 ? 2 + index : Number.POSITIVE_INFINITY;
}

function compareHistorySuggestions(
  a: string,
  b: string,
  query?: string
): number {
  const trimmedQuery = query?.trim().toLowerCase();
  if (trimmedQuery) {
    const rankA = getSuggestionMatchRank(a, trimmedQuery);
    const rankB = getSuggestionMatchRank(b, trimmedQuery);
    if (rankA !== rankB) return rankA - rankB;
  }
  return HISTORY_SORT(a, b);
}

function sortAndSlice(
  items: string[],
  query?: string,
  max = MAX_SUGGESTIONS
): string[] {
  return [...items]
    .sort((a, b) => compareHistorySuggestions(a, b, query))
    .slice(0, max);
}

function getCaretLineInfo(value: string, caret: number) {
  const allLines = value.split("\n");
  const beforeCaret = value.slice(0, caret);
  const lineIndex = beforeCaret.split("\n").length - 1;
  return { allLines, lineIndex };
}

export type HistorySuggestFieldProps = {
  value: string;
  onChange: (value: string) => void;
  /** History values used for suggestions (e.g. past names, headings). */
  historyValues: string[];
  /** Optional callback to remove a value from the underlying history store. */
  onRemoveHistoryValue?: (value: string) => void;
  /** Optional predicate for histories that also contain non-removable suggestions. */
  isHistoryValueRemovable?: (value: string) => boolean;
  /** If true, use TextArea with line-scoped suggestions; if false, use Input with whole-value suggestions. */
  multiline?: boolean;
  /** Label for the field (passed to Input/TextArea). */
  label?: string;
  /** Placeholder (passed to Input/TextArea). */
  placeholder?: string;
  hideLabel?: boolean;
  className?: string;
  labelClassName?: string;
  /** Passed through to Input when multiline is false. */
  labelStyle?: "default" | "compactLight";
  /** Passed through to Input when multiline is false. */
  inputClassName?: string;
  disabled?: boolean;
  spellCheck?: boolean;
  autoCorrect?: "on" | "off";
  /** Only for multiline: enable auto-resize on TextArea. */
  autoResize?: boolean;
  "data-ignore-undo"?: string;
  /** Fires when the field loses focus (after internal blur handling for the suggestion popover). */
  onFieldBlur?: () => void;
  /** Fires after the clear action has set the field value to an empty string. */
  onClear?: () => void;
  /** Fires when the field gains focus (alongside internal suggestion-popover handling). */
  onFieldFocus?: () => void;
};

const HistorySuggestField = ({
  value,
  onChange,
  historyValues,
  onRemoveHistoryValue,
  isHistoryValueRemovable,
  multiline = true,
  label = "Text",
  placeholder = "Text",
  hideLabel,
  className,
  labelClassName,
  labelStyle,
  inputClassName,
  disabled = false,
  spellCheck = true,
  autoCorrect = "off",
  autoResize = true,
  "data-ignore-undo": dataIgnoreUndo,
  onFieldBlur,
  onClear,
  onFieldFocus,
}: HistorySuggestFieldProps) => {
  const effectiveHideLabel = hideLabel ?? (multiline ? true : false);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState<number | null>(null);
  const [isFocused, setIsFocused] = useState(false);

  const showDropdown = suggestions.length > 0 && isFocused;

  const updateSuggestions = useCallback(
    (nextValue: string) => {
      if (!historyValues?.length) {
        setSuggestions([]);
        setActiveSuggestionIndex(null);
        return;
      }

      if (multiline) {
        const caret =
          textAreaRef.current?.selectionStart ?? nextValue.length;
        const { allLines, lineIndex } = getCaretLineInfo(nextValue, caret);
        const currentLine = (allLines[lineIndex] ?? "").trim().toLowerCase();
        const existingTrimmed = new Set(allLines.map((l) => l.trim()).filter(Boolean));
        const base = historyValues.filter((line) => {
          const t = line.trim();
          return t && !existingTrimmed.has(t);
        });
        const filtered = sortAndSlice(
          base.filter((line) => line.toLowerCase().includes(currentLine)),
          currentLine
        );
        setSuggestions(filtered);
      } else {
        const current = nextValue.trim().toLowerCase();
        if (current.length === 0) {
          const trimmed = historyValues.map((v) => v.trim()).filter(Boolean);
          setSuggestions(sortAndSlice(trimmed));
          setActiveSuggestionIndex(null);
          return;
        }
        const filtered = sortAndSlice(
          historyValues.filter(
            (v) =>
              v.trim() &&
              v.trim().toLowerCase().includes(current) &&
              v.trim().toLowerCase() !== current
          ),
          current
        );
        setSuggestions(filtered);
      }
      setActiveSuggestionIndex(null);
    },
    [historyValues, multiline]
  );

  const applySuggestion = useCallback(
    (suggestion: string) => {
      if (multiline) {
        const currentValue = textAreaRef.current?.value ?? value;
        const caret = textAreaRef.current?.selectionStart ?? currentValue.length;
        const { allLines, lineIndex } = getCaretLineInfo(currentValue, caret);
        const newLines = [...allLines];
        newLines[lineIndex] = suggestion;
        onChange(newLines.join("\n"));
      } else {
        onChange(suggestion);
      }
      // Clear the list to close the dropdown, but keep `isFocused` intact so
      // that typing again immediately re-opens suggestions without a refocus.
      setSuggestions([]);
      setActiveSuggestionIndex(null);
    },
    [multiline, onChange, value]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!suggestions.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveSuggestionIndex((prev) =>
          prev == null ? 0 : Math.min(prev + 1, suggestions.length - 1)
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveSuggestionIndex((prev) =>
          prev == null ? suggestions.length - 1 : Math.max(prev - 1, 0)
        );
      } else if (e.key === "Enter") {
        if (activeSuggestionIndex != null) {
          e.preventDefault();
          applySuggestion(suggestions[activeSuggestionIndex]);
        }
      } else if (e.key === "Escape") {
        setSuggestions([]);
        setActiveSuggestionIndex(null);
      }
    },
    [suggestions, activeSuggestionIndex, applySuggestion]
  );

  const handleChange = useCallback(
    (str: string) => {
      onChange(str);
      updateSuggestions(str);
    },
    [onChange, updateSuggestions]
  );

  const handleFocus = useCallback(() => {
    setIsFocused(true);
    updateSuggestions(value);
    onFieldFocus?.();
  }, [updateSuggestions, value, onFieldFocus]);

  const clearValue = useCallback(() => {
    onChange("");
    onClear?.();
    // Keep the field focused so the suggestion list stays open, then recompute
    // against the now-empty value (shows the full history).
    const field = multiline ? textAreaRef.current : inputRef.current;
    field?.focus();
    setIsFocused(true);
    updateSuggestions("");
  }, [onChange, onClear, updateSuggestions, multiline]);

  const commonFieldProps = {
    value,
    label,
    hideLabel: effectiveHideLabel,
    placeholder,
    className: className ?? "flex flex-col gap-1",
    labelClassName,
    disabled,
    spellCheck,
    autoCorrect,
    "data-ignore-undo": dataIgnoreUndo,
  };

  const textAreaOnChange = useCallback(
    (eOrVal: React.FormEvent<HTMLTextAreaElement> | string) => {
      const str =
        typeof eOrVal === "string"
          ? eOrVal
          : (eOrVal.target as HTMLTextAreaElement).value;
      handleChange(str);
    },
    [handleChange]
  );

  const inputOnChange = useCallback(
    (eOrVal: React.FormEvent<HTMLInputElement> | string | number) => {
      const str =
        typeof eOrVal === "object" && eOrVal !== null && "target" in eOrVal
          ? String((eOrVal.target as HTMLInputElement).value)
          : String(eOrVal);
      handleChange(str);
    },
    [handleChange]
  );

  return (
    <Popover
      open={showDropdown}
      onOpenChange={(open) => {
        // Radix only asks us to close here for genuine outside interactions
        // (interactions on the field itself and Escape are handled below and
        // never reach this callback). Treat that as the field losing focus.
        if (!open) setIsFocused(false);
      }}
    >
      <PopoverAnchor asChild>
        <div ref={anchorRef} className="relative flex w-full min-w-0 flex-col gap-1">
          {multiline ? (
            <TextArea
              ref={textAreaRef}
              {...commonFieldProps}
              onChange={
                textAreaOnChange as React.FormEventHandler<HTMLTextAreaElement> &
                ((value: string) => void)
              }
              autoResize={autoResize}
              onKeyDown={handleKeyDown}
              onFocus={handleFocus}
              onBlur={onFieldBlur}
              onClick={() => updateSuggestions(value)}
              onSelect={() => updateSuggestions(value)}
            />
          ) : (
            <Input
              ref={inputRef}
              {...commonFieldProps}
              labelStyle={labelStyle}
              inputClassName={inputClassName}
              onChange={
                inputOnChange as React.FormEventHandler<HTMLInputElement> &
                ((value: string | number) => void)
              }
              onKeyDown={handleKeyDown}
              onFocus={handleFocus}
              onBlur={onFieldBlur}
              onClick={() => updateSuggestions(value)}
              onSelect={() => updateSuggestions(value)}
              svg={!disabled && value ? X : undefined}
              svgAction={clearValue}
              svgActionAriaLabel="Clear"
            />
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={4}
        className="max-h-40 overflow-y-auto rounded border border-gray-600 bg-gray-900 p-0 py-1 shadow-lg text-left text-xs w-(--radix-popover-trigger-width)"
        data-history-suggest-content
        onOpenAutoFocus={(e) => e.preventDefault()}
        // Keep focus in the field; Escape is handled by the field's keydown so
        // suggestions can re-open on the next keystroke without a refocus.
        onEscapeKeyDown={(e) => e.preventDefault()}
        // Interactions on the field (click to place the caret, select-all, etc.)
        // must NOT dismiss the dropdown — only true outside interactions should.
        onInteractOutside={(e) => {
          const target = e.detail.originalEvent.target as Node | null;
          if (target && anchorRef.current?.contains(target)) {
            e.preventDefault();
          }
        }}
      >
        <ul role="listbox" aria-label="Suggestions">
          {suggestions.map((s, index) => (
            <li
              key={`${s}-${index}`}
              role="option"
              aria-selected={index === activeSuggestionIndex}
              className={cn(
                "cursor-pointer px-2 py-1.5 hover:bg-gray-700",
                index === activeSuggestionIndex && "bg-gray-700"
              )}
              onMouseDown={(e) => {
                e.preventDefault();
                applySuggestion(s);
              }}
            >
              {/*
                Keep every option the same height whether or not a remove control
                is shown (roster names are non-removable; free-text history is).
              */}
              <div
                data-testid="history-suggestion-row"
                className="flex min-h-[32px] items-center justify-between gap-2"
              >
                <span className="text-white">{s}</span>
                {onRemoveHistoryValue &&
                  (!isHistoryValueRemovable || isHistoryValueRemovable(s)) && (
                    <Button
                      type="button"
                      variant="tertiary"
                      svg={X}
                      iconSize="sm"
                      className="min-w-0 text-xs text-red-400 hover:text-red-200"
                      padding="p-0"
                      aria-label={`Remove "${s}" from history`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onRemoveHistoryValue(s);
                        const removedIndex = suggestions.indexOf(s);
                        setSuggestions((prev) => prev.filter((x) => x !== s));
                        setActiveSuggestionIndex((prev) => {
                          if (prev == null) return null;
                          if (removedIndex === prev) return null;
                          return removedIndex < prev ? prev - 1 : prev;
                        });
                      }}
                    />
                  )}
              </div>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
};

export default HistorySuggestField;
