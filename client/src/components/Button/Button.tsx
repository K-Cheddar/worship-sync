import React, { forwardRef, FunctionComponent, ReactNode, useRef } from "react";
import { FileQuestion, LoaderCircle } from "lucide-react";
import { Link } from "react-router-dom";
import ShadcnButton, { type ButtonVariantProps } from "@/components/ui/Button";
import Icon from "../Icon/Icon";
import { cn } from "@/utils/cnHelper";
import Spinner from "../Spinner/Spinner";
import { PendingNavigationLink } from "../../hooks/usePendingRouteNavigation";

export type ButtonProps = Omit<
  React.HTMLProps<HTMLButtonElement | HTMLAnchorElement>,
  "wrap"
> & {
  children?: ReactNode;
  svg?: FunctionComponent<React.SVGProps<SVGSVGElement>>;
  image?: string;
  variant?:
  | "primary"
  | "secondary"
  | "tertiary"
  | "cta"
  | "destructive"
  | "textLink"
  | "none";
  className?: string;
  color?: string;
  wrap?: boolean;
  iconPosition?: "left" | "right";
  gap?: string;
  isSelected?: boolean;
  truncate?: boolean;
  padding?: string;
  iconSize?: "xs" | "sm" | "md" | "lg" | "xl" | number;
  /** Default controls are compact; use prominent only for intentionally larger actions. */
  controlSize?: "compact" | "default" | "prominent";
  type?: "button" | "submit" | "reset" | undefined;
  isLoading?: boolean;
  position?: "relative" | "absolute";
  component?: "button" | "link";
  to?: string;
  state?: unknown;
  pendingNavigation?: boolean;
  pendingLabel?: string;
};

type UiVariant = NonNullable<ButtonVariantProps["variant"]>;

const variantToUi: Record<
  NonNullable<ButtonProps["variant"]>,
  UiVariant
> = {
  primary: "presentPrimary",
  secondary: "presentSecondary",
  tertiary: "presentTertiary",
  cta: "presentCta",
  destructive: "presentDestructive",
  textLink: "presentTextLink",
  none: "none",
};

const Button = forwardRef<HTMLButtonElement | HTMLAnchorElement, ButtonProps>(
  (
    {
      children,
      svg,
      className,
      color,
      variant = "primary",
      wrap = false,
      iconPosition = "left",
      gap = "gap-[6px]",
      padding,
      isSelected = false,
      truncate = false,
      iconSize: _iconSize,
      controlSize = "default",
      type = "button",
      isLoading = false,
      image,
      position = "relative",
      component = "button",
      to,
      state,
      pendingNavigation = false,
      pendingLabel,
      onClick,
      disabled = false,
      size: _htmlSize,
      ...rest
    },
    ref
  ) => {
    const fallbackRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
    const buttonRef = ref || fallbackRef;

    const iconSize = _iconSize || "sm";

    const iconColor =
      variant === "cta" || variant === "destructive" || variant === "secondary"
        ? (color ?? "#ffffff")
        : color;

    const renderIcon = (isPending = false) => (
      <Icon
        svg={isPending && svg ? LoaderCircle : svg || FileQuestion}
        color={iconColor}
        size={iconSize}
        svgClassName={isPending && svg ? "animate-spin" : undefined}
      />
    );

    const _padding = padding
      ? padding
      : variant === "textLink"
        ? "py-0.5 px-0"
        : children
          ? "py-1 px-2"
          : "p-1";

    const uiVariant: UiVariant = isSelected ? "none" : variantToUi[variant];

    const uiSize: "bare" | "present" =
      variant === "textLink" ? "bare" : "present";

    const layoutClassName = cn(
      variant === "textLink" ? "font-normal" : "font-semibold",
      `max-w-full ${children ? "justify-start" : "justify-center"}`,
      gap,
      variant !== "textLink" && "min-w-[32px] max-md:min-h-[44px] max-md:min-w-[44px]",
      variant !== "textLink" && controlSize === "compact" &&
        "min-h-[32px] max-md:min-h-[32px] max-md:min-w-[32px]",
      variant !== "textLink" && controlSize === "default" && "min-h-[32px]",
      variant !== "textLink" && controlSize === "prominent" && "min-h-[44px]",
      variant !== "textLink" && "disabled:opacity-65",
      disabled && "pointer-events-none cursor-not-allowed opacity-65",
      _padding,
      wrap
        ? "text-wrap whitespace-normal text-left break-words"
        : "whitespace-nowrap",
      truncate && "truncate",
      position,
      className
    );

    const commonContent = (isPending = false) => (
      <>
        {svg && iconPosition === "left" && renderIcon(isPending)}
        {children}
        {svg && iconPosition === "right" && renderIcon(isPending)}
        {image && <img src={image} alt={image} />}
        {isLoading && (
          <Spinner
            className="absolute top-0 bottom-0 left-0 right-0 m-auto"
            width="24px"
            borderWidth="3px"
          />
        )}
      </>
    );

    const refProp = buttonRef as React.Ref<HTMLButtonElement>;

    if (component === "link") {
      const link = pendingNavigation && !disabled ? (
        <PendingNavigationLink
          ref={refProp as React.Ref<HTMLAnchorElement>}
          to={to || "#"}
          state={state}
          pendingLabel={pendingLabel || (typeof children === "string" ? children : "this page")}
          {...rest}
          aria-label={rest["aria-label"] ?? (typeof children === "string" ? children : pendingLabel)}
          onClick={onClick as React.MouseEventHandler<HTMLAnchorElement>}
        >
          {(isPending) => (
            <>
              {isPending && !svg ? <LoaderCircle aria-hidden="true" className="absolute left-2 size-4 animate-spin" /> : null}
              {commonContent(isPending)}
            </>
          )}
        </PendingNavigationLink>
      ) : (
        <Link
          to={disabled ? "#" : to || "#"}
          state={state}
          {...rest}
          aria-disabled={disabled || undefined}
          aria-busy={isLoading || rest["aria-busy"] || undefined}
          tabIndex={disabled ? -1 : rest.tabIndex}
          onClick={(e) => {
            if (disabled) {
              e.preventDefault();
              return;
            }
            onClick?.(e as React.MouseEvent<HTMLAnchorElement>);
          }}
        >
          {commonContent()}
        </Link>
      );
      return (
        <ShadcnButton
          ref={refProp}
          asChild
          variant={uiVariant}
          size={uiSize}
          className={layoutClassName}
        >
          {link}
        </ShadcnButton>
      );
    }

    return (
      <ShadcnButton
        ref={refProp}
        type={type}
        disabled={disabled}
        variant={uiVariant}
        size={uiSize}
        className={layoutClassName}
        onClick={onClick as React.ComponentProps<"button">["onClick"]}
        {...rest}
        aria-busy={isLoading || rest["aria-busy"] || undefined}
      >
        {commonContent()}
      </ShadcnButton>
    );
  }
);

Button.displayName = "Button";

export default Button;
