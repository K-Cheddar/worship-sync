import SearchInput from "../../../components/Input/SearchInput";

type EntityListSearchProps = {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  clearable?: boolean;
};

const EntityListSearch = ({
  label,
  placeholder,
  value,
  onChange,
  className,
  clearable = true,
}: EntityListSearchProps) => (
  <SearchInput
    className={className}
    label={label}
    hideLabel
    placeholder={placeholder ?? `Search ${label.toLowerCase()}…`}
    value={value}
    onChange={(next) => onChange(String(next))}
    clearable={clearable}
  />
);

export default EntityListSearch;
