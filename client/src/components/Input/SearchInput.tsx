import { useCallback, useRef, type ReactNode, type Ref } from "react";
import { Search, X } from "lucide-react";
import Button from "../Button/Button";
import Input, { type InputProps } from "./Input";

export type SearchInputProps = Omit<
  InputProps,
  | "value"
  | "onChange"
  | "svg"
  | "svgAction"
  | "svgActionAriaLabel"
  | "endAdornment"
  | "trailingAdornmentPaddingClassName"
  | "ref"
> & {
  value: string;
  onChange: (value: string) => void;
  clearable?: boolean;
  /** Keep a search icon visible in the trailing area while the value is empty. */
  showSearchIconWhenEmpty?: boolean;
  endAdornment?: ReactNode;
  /** Expose the input element to picker owners that manage focus or keyboard navigation. */
  inputRef?: Ref<HTMLInputElement>;
};

/** Search field behavior shared by list, library, and picker search inputs. */
const SearchInput = ({
  value,
  onChange,
  clearable = true,
  showSearchIconWhenEmpty = false,
  endAdornment,
  type = "text",
  disabled = false,
  readOnly = false,
  density = "default",
  inputRef: externalInputRef,
  ...inputProps
}: SearchInputProps) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const setInputRef = useCallback((element: HTMLInputElement | null) => {
    inputRef.current = element;
    if (typeof externalInputRef === "function") {
      externalInputRef(element);
    } else if (externalInputRef) {
      externalInputRef.current = element;
    }
  }, [externalInputRef]);
  const showClearButton = clearable && value.length > 0;
  let trailingAdornmentPaddingClassName: string | undefined;
  if (showClearButton) {
    trailingAdornmentPaddingClassName =
      density === "compact" ? "pr-[42px] !pr-[42px]" : "pr-[50px] !pr-[50px]";
    if (endAdornment) {
      trailingAdornmentPaddingClassName =
        density === "compact" ? "pr-[74px] !pr-[74px]" : "pr-[80px] !pr-[80px]";
    }
  }
  const trailingAdornment = (showClearButton || showSearchIconWhenEmpty || endAdornment) ? (
    <div className="flex items-center gap-0.5">
      {endAdornment}
      {showClearButton ? (
        <Button
          type="button"
          variant="tertiary"
          svg={X}
          iconSize="sm"
          padding="p-1"
          controlSize={density === "compact" ? "compact" : "default"}
          className={density === "compact"
            ? "inline-flex size-[32px] min-h-[32px] min-w-[32px] shrink-0 items-center justify-center"
            : "inline-flex size-[32px] min-h-[32px] min-w-[32px] shrink-0 items-center justify-center max-md:size-[44px] max-md:min-h-[44px] max-md:min-w-[44px]"}
          aria-label="Clear search"
          disabled={disabled || readOnly}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        />
      ) : null}
      {!showClearButton && showSearchIconWhenEmpty ? (
        <Search className="mr-1.5 size-4 shrink-0 text-neutral-400" aria-hidden="true" />
      ) : null}
    </div>
  ) : undefined;

  return (
    <Input
      {...inputProps}
      ref={setInputRef}
      type={type === "search" ? "text" : type}
      value={value}
      disabled={disabled}
      readOnly={readOnly}
      onChange={(next) => onChange(String(next ?? ""))}
      endAdornment={trailingAdornment}
      trailingAdornmentPaddingClassName={trailingAdornmentPaddingClassName}
      density={density}
    />
  );
};

export default SearchInput;
