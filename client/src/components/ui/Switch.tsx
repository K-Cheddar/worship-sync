"use client";
import * as React from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { cn } from "../../utils/cnHelper";

type SwitchProps = React.ComponentProps<typeof SwitchPrimitive.Root> & {
  color?: string;
  icon?: React.ReactNode;
};

const Switch = ({ className, color = "#06b6d4", icon, ...props }: SwitchProps) => {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "control-spacing group peer relative inline-flex h-auto min-h-[32px] max-md:min-h-[44px] w-11 max-md:w-[44px] shrink-0 cursor-pointer items-center rounded-full bg-transparent shadow-xs outline-none transition-[background-color,border-color,box-shadow,filter] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
        "before:pointer-events-none before:absolute before:left-1/2 before:top-1/2 before:h-[1.15rem] before:w-8 before:-translate-x-1/2 before:-translate-y-1/2 before:rounded-full before:border before:border-white before:bg-gray-600 before:transition-colors max-md:before:h-[24px] max-md:before:w-[40px]",
        "data-[state=unchecked]:enabled:hover:before:border-white/45 data-[state=unchecked]:enabled:hover:before:bg-gray-500",
        "data-[state=checked]:before:bg-(--switch-color) data-[state=checked]:enabled:hover:before:border-white/50 data-[state=checked]:enabled:hover:before:brightness-110 data-[state=checked]:enabled:hover:before:shadow-[0_0_12px_rgba(255,255,255,0.2)]",
        className
      )}
      style={{ "--switch-color": color } as React.CSSProperties}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none relative z-10 ml-1.5 flex size-4 max-md:ml-[2px] max-md:size-[24px] items-center justify-center rounded-full bg-background ring-0 transition-transform duration-150 ease-out group-hover:scale-105 data-[state=checked]:translate-x-[calc(100%-2px)] data-[state=unchecked]:translate-x-0 dark:data-[state=unchecked]:bg-foreground dark:data-[state=checked]:bg-primary-foreground"
        )}
      >
        {icon}
      </SwitchPrimitive.Thumb>
    </SwitchPrimitive.Root>
  );
};
export { Switch };
