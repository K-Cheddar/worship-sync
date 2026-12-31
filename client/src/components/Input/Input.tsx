import {
  FocusEvent,
  FunctionComponent,
  HTMLProps,
  KeyboardEvent,
  SVGProps,
  useId,
  useState,
} from "react";
import { cn } from "@/utils/cnHelper";
import Button from "../Button/Button";
import UIInput from "@/components/ui/Input";
import Label from "@/components/ui/Label";

export type InputLabelLayout = "stacked" | "inline";

/** `compactLight`: small label, medium weight, white text (dark surfaces like service time controls). */
export type InputLabelStyle = "default" | "compactLight";

export type InputProps = Omit<HTMLProps<HTMLInputElement>, "onChange" | "value"> & {
  className?: string;
  density?: "default" | "compact";
  type?: string;
  value: string | number;
  label?: string;
  /** `stacked`: label above the field (default). `inline`: label to the left of the field on one row. */
  labelLayout?: InputLabelLayout;
  /** Stacked label density and color. `compactLight` matches small gray field labels but uses white text. */
  labelStyle?: InputLabelStyle;
  hideLabel?: boolean;
  onChange: (value: string | number) => void;
  labelClassName?: string;
  labelFontSize?: string;
  svg?: FunctionComponent<SVGProps<SVGSVGElement>>;
  svgAction?: () => void;
  /** For icon-only trailing actions (e.g. show password, clear search) */
  svgActionAriaLabel?: string;
  color?: string;
  svgPadding?: string;
  svgClassName?: string;
  inputTextSize?: string;
  hideSpinButtons?: boolean;
  inputWidth?: string;
  inputClassName?: string;
  endAdornment?: React.ReactNode;
  /** Override the reserved right padding when an endAdornment contains multiple controls. */
  trailingAdornmentPaddingClassName?: string;
  /** Shown below the input field, above error text */
  helperText?: string;
  /** Classes for the helper line (default suits dark toolbars / gray cards) */
  helperTextClassName?: string;
  /** Shown below the input; pairs with aria-invalid / aria-describedby */
  errorText?: string;
  /**
   * With `type="text"`, ArrowUp/ArrowDown adjust the parsed number by this step (e.g. font-size fields).
   * Optional `min` / `max` clamp the result when set.
   */
  numericArrowStep?: number;
  /** When the value does not parse as a number, arrow keys start from this base (with `numericArrowStep`). */
  numericArrowEmptyBase?: number;
  /**
   * When true, an empty number field stays empty on blur instead of becoming
   * 0 or min. Use for optional fields (e.g. birth year).
   */
  allowEmptyOnBlur?: boolean;
};

function stepForArrowIncrement(
  step: string | number | undefined,
): number {
  if (step == null || step === "any") return 1;
  const n = typeof step === "number" ? step : parseFloat(String(step));
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function parseOptionalBound(
  v: string | number | undefined,
): number | undefined {
  if (v === "" || v === undefined) return undefined;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : undefined;
}

/** Empty/invalid number fields become 0 on blur, then clamp to optional min/max. */
export function coerceNumberInputOnBlur(
  raw: string | number,
  minVal?: number,
  maxVal?: number,
  options?: { allowEmpty?: boolean },
): number | "" {
  const trimmed = typeof raw === "number" ? String(raw) : String(raw ?? "").trim();
  if (trimmed === "" && options?.allowEmpty) return "";
  const parsed = trimmed === "" ? NaN : Number(trimmed);
  let n = Number.isFinite(parsed) ? parsed : 0;
  if (minVal !== undefined) n = Math.max(minVal, n);
  if (maxVal !== undefined) n = Math.min(maxVal, n);
  return n;
}

function numberInputDisplayValue(value: string | number): string {
  if (value === "" || value === undefined || value === null) return "";
  return String(value);
}

const Input = ({
  className,
  density = "default",
  type = "text",
  id,
  value,
  onChange,
  label,
  labelLayout = "stacked",
  labelStyle = "default",
  hideLabel = false,
  labelClassName,
  labelFontSize = "text-sm",
  svg,
  svgAction,
  svgActionAriaLabel,
  color = "#a3a3a3",
  disabled = false,
  svgPadding = "p-0.5",
  svgClassName = "right-px",
  inputTextSize = "text-sm",
  hideSpinButtons = true,
  inputWidth = "w-full",
  inputClassName,
  endAdornment: _endAdornment,
  trailingAdornmentPaddingClassName,
  helperText,
  helperTextClassName,
  errorText,
  numericArrowStep,
  numericArrowEmptyBase,
  allowEmptyOnBlur = false,
  min,
  max,
  step,
  onKeyDown: onKeyDownProp,
  ...rest
}: InputProps) => {
  const generatedId = useId();
  const inputId = id || generatedId;
  const helperId = useId();
  const errorId = useId();
  const isNumberType = type === "number";
  const [numberDraft, setNumberDraft] = useState<string | null>(null);

  const {
    "aria-describedby": ariaDescribedByProp,
    onBlur: onBlurProp,
    onFocus: onFocusProp,
    ...restForInput
  } = rest;

  const minVal = parseOptionalBound(min);
  const maxVal = parseOptionalBound(max);
  const displayValue =
    isNumberType && numberDraft !== null
      ? numberDraft
      : numberInputDisplayValue(value);

  const commitNumberValue = (next: number) => {
    if (numberDraft !== null) setNumberDraft(String(next));
    onChange(next);
  };

  const handleFocus = (e: FocusEvent<HTMLInputElement>) => {
    if (isNumberType) {
      setNumberDraft(numberInputDisplayValue(value));
    }
    onFocusProp?.(e);
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    if (isNumberType) {
      const raw = numberDraft !== null ? numberDraft : numberInputDisplayValue(value);
      const coerced = coerceNumberInputOnBlur(raw, minVal, maxVal, {
        allowEmpty: allowEmptyOnBlur,
      });
      setNumberDraft(null);
      onChange(coerced);
    }
    onBlurProp?.(e);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyDownProp?.(e);
    if (e.defaultPrevented) return;

    if (isNumberType && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const inc = stepForArrowIncrement(step);
      const source =
        numberDraft !== null ? numberDraft : numberInputDisplayValue(value);
      const raw = parseFloat(source);
      let current = Number.isFinite(raw) ? raw : minVal ?? 0;
      const delta = e.key === "ArrowUp" ? inc : -inc;
      let next = current + delta;
      if (minVal !== undefined) next = Math.max(minVal, next);
      if (maxVal !== undefined) next = Math.min(maxVal, next);
      commitNumberValue(Number(next));
      return;
    }

    if (
      numericArrowStep != null &&
      type === "text" &&
      (e.key === "ArrowUp" || e.key === "ArrowDown")
    ) {
      e.preventDefault();
      const str = String(value ?? "");
      const parsed = parseFloat(str.trim());
      const base = Number.isFinite(parsed)
        ? parsed
        : numericArrowEmptyBase ?? 0;
      const delta = e.key === "ArrowUp" ? numericArrowStep : -numericArrowStep;
      let next = base + delta;
      if (minVal !== undefined) next = Math.max(minVal, next);
      if (maxVal !== undefined) next = Math.min(maxVal, next);
      onChange(String(next));
    }
  };

  const describedByIds = [
    helperText ? helperId : null,
    errorText ? errorId : null,
    ariaDescribedByProp,
  ]
    .filter(Boolean)
    .join(" ");

  const hasTrailingAction = Boolean(svg || _endAdornment);

  let endAdornment = _endAdornment;

  const showLabel = label != null;
  const isInlineLabel = labelLayout === "inline" && showLabel;
  const isCompactLightLabel = labelStyle === "compactLight";

  const labelEl = showLabel ? (
    <Label
      htmlFor={inputId}
      className={cn(
        isCompactLightLabel
          ? "text-xs font-medium text-white"
          : cn(labelFontSize, "font-semibold"),
        isInlineLabel
          ? "shrink-0 py-0 pl-0 pr-0"
          : isCompactLightLabel
            ? "p-0"
            : "p-1",
        hideLabel && "sr-only",
        labelClassName
      )}
    >
      {label}
      {isCompactLightLabel ? "" : ":"}
    </Label>
  ) : null;

  if (svg) {
    endAdornment = (
      <Button
        type="button"
        svg={svg}
        variant="tertiary"
        className={cn(
          "inline-flex h-7 w-7 min-h-0 max-lg:h-[2rem] max-lg:min-h-0 shrink-0 items-center justify-center",
          svgClassName,
        )}
        padding={svgPadding}
        color={color}
        onClick={svgAction}
        tabIndex={-1}
        iconSize="sm"
        aria-label={svgActionAriaLabel}
      />
    );
  }

  /** `flex` + `w-full`/`flex-1`: Safari mishandles `width:100%` on inline spans, which can collapse password fields. */
  const inputWrapClassName = cn(
    "relative flex min-w-0 items-stretch",
    isInlineLabel ? "flex-1" : "w-full"
  );

  const inputControl = (
    <span className={inputWrapClassName}>
      <UIInput
        className={cn(
          "peer py-0 pl-2 shadow-none",
          inputTextSize,
          inputWidth,
          hideSpinButtons &&
          "appearance-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [-moz-appearance:textfield]",
          inputClassName,
          density === "compact" &&
            "h-[32px] min-h-[32px] max-md:min-h-[32px] py-0 text-sm",
          // After inputClassName so px-* from callers cannot collapse clear-button room.
          // Important: callers may include px-* utilities whose generated
          // CSS order can otherwise override the clear-button padding.
          hasTrailingAction
            ? trailingAdornmentPaddingClassName ?? "pr-10 !pr-10"
            : "pr-2",
        )}
        {...restForInput}
        type={type}
        value={displayValue}
        disabled={disabled}
        data-ignore-undo="true"
        aria-invalid={Boolean(errorText)}
        aria-describedby={describedByIds || undefined}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onChange={(e) => {
          const val = e.target.value;
          if (isNumberType) {
            setNumberDraft(val);
            onChange(val === "" ? "" : Number(val));
          } else {
            onChange(val as string);
          }
        }}
        onKeyDown={handleKeyDown}
        min={min}
        max={max}
        step={step}
        id={inputId}
      />
      {endAdornment && (
        <div className="pointer-events-none absolute top-0 bottom-0 right-1.5 flex items-center">
          <span className="pointer-events-auto">{endAdornment}</span>
        </div>
      )}
    </span>
  );

  const stackedLabelGap =
    showLabel && !isInlineLabel && isCompactLightLabel;

  return (
    <div
      className={cn(
        "group relative h-fit",
        stackedLabelGap && "flex flex-col gap-0.5",
        className
      )}
    >
      {isInlineLabel ? (
        <div className="flex w-full min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1">
          {labelEl}
          {inputControl}
        </div>
      ) : (
        <>
          {labelEl}
          {inputControl}
        </>
      )}
      {helperText ? (
        <p
          id={helperId}
          className={cn(
            "mt-1 text-xs leading-relaxed text-gray-400",
            helperTextClassName
          )}
        >
          {helperText}
        </p>
      ) : null}
      {errorText ? (
        <p id={errorId} className="mt-1 text-sm text-red-400" role="alert">
          {errorText}
        </p>
      ) : null}
    </div>
  );
};

export default Input;
