import { Option } from "../../types";
import cn from "classnames";
import { Fragment, useId, useMemo, type AriaAttributes, type ReactNode } from "react";
import Label from "@/components/ui/Label";
import {
  Select as RadixSelect,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/Select";

type OptionSection = { group?: string; options: Option[] };
export type SelectLabelLayout = "stacked" | "inline";

/**
 * Radix throws on an item whose value is an empty string — it reserves "" for
 * clearing the selection. "" is still the natural "no filter" value for our
 * callers (for example an "All teams" choice), so swap it for a private
 * sentinel on the way into Radix and swap it back on the way out. Callers keep
 * seeing "" and never have to invent a sentinel of their own.
 */
const EMPTY_OPTION_VALUE = "__worshipsync_empty_option__";

const toRadixValue = (value: string) =>
  value === "" ? EMPTY_OPTION_VALUE : value;

const fromRadixValue = (value: string) =>
  value === EMPTY_OPTION_VALUE ? "" : value;

// Split the flat option list into rendered sections: consecutive options sharing
// a `group` become one labelled section, ungrouped options stay flat. Callers
// that never set `group` get exactly the previous flat rendering.
const toOptionSections = (options: Option[]): OptionSection[] =>
  options.reduce<OptionSection[]>((sections, option) => {
    const current = sections[sections.length - 1];
    if (current && current.group === option.group) {
      current.options.push(option);
      return sections;
    }
    sections.push({ group: option.group, options: [option] });
    return sections;
  }, []);

const renderOption = (option: Option) => (
  <SelectItem key={option.value} value={toRadixValue(option.value)} textValue={option.textValue} disabled={option.disabled}>
    {option.className ? (
      <span className={option.className}>{option.label}</span>
    ) : (
      option.label
    )}
  </SelectItem>
);

export type SelectProps = Pick<AriaAttributes, "aria-label" | "aria-labelledby" | "aria-describedby"> & {
  options: Option[];
  className?: string;
  value: string;
  onChange: (value: string) => void;
  /** Optional text to show in the trigger for the selected option. */
  selectedValueLabel?: ReactNode;
  placeholder?: string;
  size?: "sm" | "default";
  density?: "default" | "compact";
  label?: string;
  /** `stacked`: label above the field (default). `inline`: label to the left of the field. */
  labelLayout?: SelectLabelLayout;
  labelClassName?: string;
  labelFontSize?: string;
  hideLabel?: boolean;
  selectClassName?: string;
  textColor?: string;
  backgroundColor?: string;
  chevronColor?: string;
  contentBackgroundColor?: string;
  contentTextColor?: string;
  disabled?: boolean;
  id?: string;
  /** Skip Radix focus restore to the trigger when the menu closes. */
  suppressCloseAutoFocus?: boolean;
  /** Extra classes for the dropdown panel (for example max height). */
  contentClassName?: string;
  /** Controlled open state (forwarded to Radix Select root). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  required?: boolean;
  ariaInvalid?: boolean;
  errorText?: string;
};

const Select = ({
  options,
  value,
  onChange,
  selectedValueLabel,
  placeholder = "Select...",
  size = "default",
  density = "default",
  label,
  labelLayout = "stacked",
  hideLabel = false,
  className,
  labelClassName,
  labelFontSize = "text-sm",
  selectClassName,
  textColor = "text-neutral-100",
  backgroundColor = "bg-neutral-900",
  chevronColor,
  contentBackgroundColor,
  contentTextColor,
  disabled = false,
  id: idProp,
  suppressCloseAutoFocus = false,
  contentClassName,
  open,
  onOpenChange,
  required = false,
  ariaInvalid = false,
  errorText,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  ...rest
}: SelectProps) => {
  const generatedId = useId();
  const id = idProp || generatedId;
  const errorId = useId();
  const describedBy = [ariaDescribedBy, errorText ? errorId : null].filter(Boolean).join(" ") || undefined;

  // Radix determines controlled-vs-uncontrolled from whether `value` is
  // `undefined` on the *first* render, then warns if that ever flips — which
  // it would the moment an async options list (for example saved plans)
  // finishes loading and `value` starts matching an option. The sentinel
  // keeps this prop a defined string for the component's whole lifetime;
  // An unmatched caller value uses Radix's empty controlled value so its
  // placeholder remains visible. The sentinel is reserved for a real option
  // whose caller-facing value is the empty string.
  const valueExists = options.some((option) => option.value === value);
  const selectValue = valueExists ? toRadixValue(value) : "";
  const sections = useMemo(() => toOptionSections(options), [options]);

  return (
    <div
      className={cn(
        "group relative h-fit",
        labelLayout === "inline" && "flex items-center gap-2",
        className,
      )}
    >
      {label ? (
        <Label
          htmlFor={id}
          className={cn(
            labelFontSize,
            "font-semibold p-1",
            labelLayout === "inline" && "shrink-0 p-0",
            hideLabel && "sr-only",
            labelClassName,
          )}
        >
          {label}:
        </Label>
      ) : null}
      <RadixSelect
        value={selectValue}
        onValueChange={(next) => onChange(fromRadixValue(next))}
        disabled={disabled}
        open={open}
        onOpenChange={onOpenChange}
        {...rest}
      >
        <SelectTrigger
          id={id}
          size={size}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={describedBy}
          aria-required={required}
          aria-invalid={ariaInvalid || Boolean(errorText)}
          className={cn(
            density === "compact" &&
              "h-[32px] min-h-[32px] max-md:min-h-[32px] py-0",
            backgroundColor,
            selectClassName,
            textColor,
          )}
          chevronColor={chevronColor}
        >
          <SelectValue placeholder={placeholder}>{selectedValueLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent
          className={contentClassName}
          contentBackgroundColor={contentBackgroundColor}
          contentTextColor={contentTextColor}
          onCloseAutoFocus={
            suppressCloseAutoFocus ? (e) => e.preventDefault() : undefined
          }
        >
          {sections.map((section, index) => (
            <Fragment key={`${section.group ?? "ungrouped"}-${index}`}>
              {index > 0 && section.group ? <SelectSeparator /> : null}
              {section.group ? (
                <SelectGroup>
                  <SelectLabel>{section.group}</SelectLabel>
                  {section.options.map(renderOption)}
                </SelectGroup>
              ) : (
                section.options.map(renderOption)
              )}
            </Fragment>
          ))}
        </SelectContent>
      </RadixSelect>
      {errorText ? <p id={errorId} className="mt-1 text-sm text-red-400" role="alert">{errorText}</p> : null}
    </div>
  );
};

export default Select;
