import cn from "classnames";
import { FunctionComponent, useMemo } from "react";

type IconProps = {
  svg: FunctionComponent<React.SVGProps<SVGSVGElement>>;
  size?: "xs" | "sm" | "md" | "lg" | "xl" | number;
  className?: string;
  svgClassName?: string;
  /** Optional icon size for narrow layouts while keeping the desktop size stable. */
  mobileSize?: "xs" | "sm" | "md" | "lg" | "xl" | number;
  /** @deprecated Icon size is now always explicit; retained for existing callers. */
  overrideSmallMobile?: boolean;
  alt?: string;
  color?: string;
};

const Icon = ({ svg: SVG, size = "md", mobileSize, className, svgClassName, color, alt }: IconProps) => {
  /** Use `size-*` (not only `w-*`/`h-*`) so parent shadcn buttons skip `[&_svg:not([class*='size-'])]:size-4`. */
  const width = useMemo(() => {
    const getWidth = (iconSize: IconProps["size"]) => {
      switch (iconSize) {
        case "xs":
          return "size-[12px]";
        case "sm":
          return "size-[16px]";
        case "md":
          return "size-[20px]";
        case "lg":
          return "size-[24px]";
        case "xl":
          return "size-[32px]";
        default:
          return `size-[${iconSize}px]`;
      }
    };
    return `${getWidth(size)}${mobileSize ? ` max-md:${getWidth(mobileSize)}` : ""}`;
  }, [size, mobileSize]);

  return (
    <span className={cn("flex items-center justify-center", className)}>
      <SVG
        className={cn(
          width,
          "shrink-0",
          svgClassName
        )}
        color={color}
      />
    </span>
  );
};

export default Icon;
