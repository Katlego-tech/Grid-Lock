import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

// Restyled with the console's tokens; shadcn's stock theme is not used. `primary` is the filled
// `.ack.primary` of the reference, `outline` the plain `.ack`.
const buttonVariants = cva(
  "inline-flex min-h-hit cursor-pointer items-center justify-center whitespace-nowrap rounded-gl border-[1.5px] border-ink px-[18px] text-[15px] font-bold disabled:cursor-default disabled:opacity-60",
  {
    variants: {
      variant: {
        primary: "bg-ink text-white",
        outline: "bg-surface text-ink",
      },
    },
    defaultVariants: { variant: "outline" },
  },
);

export type ButtonProps = ComponentProps<"button"> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, type = "button", ...props }: ButtonProps) {
  return (
    <button
      type={type}
      data-variant={variant ?? "outline"}
      className={cn(buttonVariants({ variant }), className)}
      {...props}
    />
  );
}
