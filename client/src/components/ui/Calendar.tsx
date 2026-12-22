"use client";

import * as React from "react";
import { DayPicker } from "react-day-picker";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@/utils/cnHelper";

export type CalendarProps = React.ComponentProps<typeof DayPicker>;

const currentYear = new Date().getFullYear();

/**
 * Dark/cyan themed calendar built on react-day-picker v9. Defaults to month +
 * year dropdowns for quick navigation; the prev/next arrows also work. Used by
 * `DatePicker`, but can be reused directly for inline calendars.
 */
const Calendar = ({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "dropdown",
  startMonth = new Date(1920, 0),
  endMonth = new Date(currentYear + 10, 11),
  ...props
}: CalendarProps) => {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      captionLayout={captionLayout}
      startMonth={startMonth}
      endMonth={endMonth}
      className={cn(
        "p-3 text-sm text-gray-100 max-lg:p-4 max-lg:text-base",
        className,
      )}
      classNames={{
        months: "flex flex-col gap-4",
        month: "relative flex flex-col gap-4",
        month_caption:
          "flex h-8 max-lg:h-11 items-center justify-center px-9 max-lg:px-11",
        caption_label: "text-sm max-lg:text-base font-semibold text-white",
        dropdowns: "flex items-center justify-center gap-2 max-lg:gap-3",
        dropdown_root: "relative",
        dropdown:
          "cursor-pointer rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-sm max-lg:px-3 max-lg:py-2 max-lg:text-base font-medium text-gray-100 outline-none hover:border-gray-600 focus-visible:ring-2 focus-visible:ring-cyan-500/40",
        nav: "absolute inset-x-0 top-0 z-10 flex items-center justify-between",
        button_previous: cn(
          "inline-flex h-8 w-8 max-lg:h-[44px] max-lg:w-[44px] items-center justify-center rounded-md border border-gray-700",
          "text-gray-300 hover:bg-gray-800 hover:text-white disabled:opacity-40",
        ),
        button_next: cn(
          "inline-flex h-8 w-8 max-lg:h-[44px] max-lg:w-[44px] items-center justify-center rounded-md border border-gray-700",
          "text-gray-300 hover:bg-gray-800 hover:text-white disabled:opacity-40",
        ),
        month_grid: "w-full border-collapse",
        weekdays: "flex w-full",
        weekday:
          "w-9 max-lg:flex-1 max-lg:w-auto text-xs max-lg:text-sm font-medium text-gray-400",
        week: "flex w-full mt-1 max-lg:gap-0.5",
        day: "h-8 w-8 max-lg:h-auto max-lg:w-auto max-lg:min-w-0 max-lg:flex-1 p-0 text-center",
        day_button: cn(
          "inline-flex h-8 w-8 max-lg:h-auto max-lg:w-full max-lg:min-h-[44px] items-center justify-center rounded-md font-normal max-lg:text-base",
          "text-gray-100 hover:bg-gray-800 aria-selected:opacity-100",
        ),
        selected: cn(
          "[&>button]:bg-cyan-500 [&>button]:text-white [&>button]:hover:bg-cyan-400",
        ),
        range_start: cn(
          "rounded-l-md bg-cyan-500/20",
          "[&>button]:rounded-r-none [&>button]:bg-cyan-500 [&>button]:text-white [&>button]:hover:bg-cyan-400",
        ),
        range_middle: cn(
          "rounded-none bg-cyan-500/20",
          "[&>button]:rounded-none [&>button]:bg-cyan-500/20 [&>button]:text-white [&>button]:hover:bg-cyan-500/30",
        ),
        range_end: cn(
          "rounded-r-md bg-cyan-500/20",
          "[&>button]:rounded-l-none [&>button]:bg-cyan-500 [&>button]:text-white [&>button]:hover:bg-cyan-400",
        ),
        today: "[&>button]:border [&>button]:border-cyan-400/60",
        outside: "[&>button]:text-gray-600",
        disabled: "[&>button]:text-gray-700 [&>button]:opacity-50",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) => {
          const Comp = orientation === "left" ? ChevronLeft : ChevronRight;
          return <Comp className="h-4 w-4 max-lg:h-5 max-lg:w-5" />;
        },
        Dropdown: ({ options, value, onChange, "aria-label": ariaLabel }) => (
          <select
            aria-label={ariaLabel}
            value={value}
            onChange={onChange}
            className="h-8 min-h-[32px] cursor-pointer rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-sm max-lg:h-auto max-lg:min-h-[44px] max-lg:px-3 max-lg:py-2 max-lg:text-base font-medium text-gray-100 outline-none hover:border-gray-600 focus-visible:ring-2 focus-visible:ring-cyan-500/40"
          >
            {options?.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </select>
        ),
      }}
      {...props}
    />
  );
};

export default Calendar;
