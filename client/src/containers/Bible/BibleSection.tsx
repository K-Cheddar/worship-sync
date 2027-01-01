import { useEffect, useRef, useState } from "react";
import Button from "../../components/Button/Button";
import { bookType, chapterType, verseType } from "../../types";
import { keepElementInView } from "../../utils/generalUtils";

/** Lower match index = stronger match (prefix beats interior matches like "eph" in Zephaniah). */
const sortBooksBySearchRelevance = (
  books: bookType[],
  queryLower: string
): bookType[] =>
  [...books].sort((a, b) => {
    const aPos = a.name.toLowerCase().indexOf(queryLower);
    const bPos = b.name.toLowerCase().indexOf(queryLower);
    if (aPos !== bPos) return aPos - bPos;
    return a.index - b.index;
  });

type BibleSectionProps = {
  initialList: bookType[] | chapterType[] | verseType[];
  setValue: (value: number) => void;
  onSelect?: (value: number) => void;
  value: number;
  type: "book" | string;
  min?: number;
  searchValue: string;
  label?: string;
};

const BibleSection = ({
  initialList = [],
  setValue,
  onSelect,
  value,
  type,
  min,
  searchValue,
  label,
}: BibleSectionProps) => {
  const [filteredList, setFilteredList] = useState(initialList);
  const prevBookSearchRef = useRef<string | null>(null);

  useEffect(() => {
    let updatedFilteredList;

    if (type === "book") {
      const queryLower = searchValue.toLowerCase();
      const matched = (initialList as bookType[]).filter(({ name }) =>
        name.toLowerCase().includes(queryLower)
      );
      updatedFilteredList = queryLower
        ? sortBooksBySearchRelevance(matched, queryLower)
        : matched;
      setFilteredList(updatedFilteredList);

      const bookSearchChanged = prevBookSearchRef.current !== searchValue;
      prevBookSearchRef.current = searchValue;

      const isValueInList = updatedFilteredList.some(
        ({ index }) => index === value
      );
      const first = updatedFilteredList[0];

      if (first && queryLower && bookSearchChanged) {
        setValue(first.index);
      } else if (first && !isValueInList) {
        setValue(first.index);
      }
      return;
    } else if (type === "chapter") {
      updatedFilteredList = (initialList as chapterType[]).filter(({ name }) =>
        name.includes(searchValue)
      );
      setFilteredList(updatedFilteredList);
    } else if (type === "verse") {
      updatedFilteredList = (initialList as verseType[]).filter(
        ({ name, index }) => {
          if (min) {
            return name.includes(searchValue) && index >= min;
          }
          return name.includes(searchValue);
        }
      );
      setFilteredList(updatedFilteredList);
    }

    const isValueInList = updatedFilteredList?.some(
      ({ index }) => index === value
    );

    if (updatedFilteredList?.[0] && !isValueInList) {
      setValue(updatedFilteredList[0].index);
    }
  }, [searchValue, initialList, setValue, type, value, min, label]);

  useEffect(() => {
    const currentElement = document.getElementById(
      `bible-section-${label || type}-${value}`
    );
    const parentElement = document.getElementById(
      `bible-section-${label || type}`
    );

    const scrollToElement = () => {
      if (currentElement && parentElement) {
        keepElementInView({
          child: currentElement,
          parent: parentElement,
        });
      }
    };

    scrollToElement();
  }, [value, label, type]);

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col gap-1"
      role="group"
      aria-label={label || type}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          const currentIndex = filteredList.findIndex(
            ({ index }) => index === value
          );
          const nextIndex = Math.min(currentIndex + 1, filteredList.length - 1);
          const nextItem = filteredList[nextIndex];
          if (nextItem) {
            setValue(nextItem.index);
          }
          e.preventDefault();
        }
        if (e.key === "ArrowUp") {
          const currentIndex = filteredList.findIndex(
            ({ index }) => index === value
          );
          const prevIndex = Math.max(currentIndex - 1, 0);
          const prevItem = filteredList[prevIndex];
          if (prevItem) {
            setValue(prevItem.index);
          }
          e.preventDefault();
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const currentElement = document.getElementById(
            `bible-section-${label || type}-${value}`
          );
          if (currentElement) {
            currentElement.focus();
          }
        }
      }}
    >
      <p className="rounded-md bg-gray-800 px-1 py-1 text-center text-xs font-semibold capitalize leading-tight sm:text-sm">
        {label || type}
      </p>
      <ul
        className="scrollbar-variable flex-1 min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain px-0 pb-2"
        id={`bible-section-${label || type}`}
        tabIndex={-1}
      >
        {filteredList.map(({ name, index }) => {
          const isSelected = index === value;
          return (
            <li key={name}>
              <Button
                tabIndex={-1}
                variant="none"
                controlSize="compact"
                wrap
                id={`bible-section-${label || type}-${index}`}
                onClick={() => {
                  setValue(index);
                  onSelect?.(index);
                }}
                className={`w-full min-w-0 items-center justify-center px-1 py-1 text-sm leading-tight ${
                  isSelected ? "bg-gray-900" : "hover:bg-gray-500"
                }`}
              >
                {name}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default BibleSection;
