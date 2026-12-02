import SearchInput from "../Input/SearchInput";

type SongSearchInputProps = {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  hideLabel?: boolean;
  label?: string;
  labelClassName?: string;
  inputClassName?: string;
  className?: string;
  /** When false, no trailing icon if the field is empty (matches library page). */
  showSearchIconWhenEmpty?: boolean;
};

/**
 * Search field used for song title/lyrics filtering (import drawer + shared styling).
 */
const SongSearchInput = ({
  value,
  onChange,
  disabled = false,
  placeholder,
  hideLabel = false,
  label = "Search",
  labelClassName,
  inputClassName,
  className = "shrink-0",
  showSearchIconWhenEmpty = true,
}: SongSearchInputProps) => {
  const resolvedPlaceholder =
    placeholder === undefined ? "Search by title or lyrics" : placeholder;

  return (
    <SearchInput
      label={label}
      labelClassName={labelClassName}
      inputClassName={inputClassName}
      hideLabel={hideLabel}
      className={className}
      value={value}
      disabled={disabled}
      onChange={(val) => onChange(String(val ?? ""))}
      placeholder={resolvedPlaceholder}
      showSearchIconWhenEmpty={showSearchIconWhenEmpty}
      data-ignore-undo="true"
    />
  );
};

export default SongSearchInput;
