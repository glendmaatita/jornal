import { cva } from "class-variance-authority"

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-[10px] text-[15px] font-semibold whitespace-nowrap transition-[filter,background-color,border-color,box-shadow,transform] outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-blue)]/40 disabled:pointer-events-none disabled:opacity-50 active:translate-y-px [&_svg]:pointer-events-none [&_svg]:size-4",
  {
    variants: {
      variant: {
        default:
          "teofin-gradient text-white shadow-[0_6px_18px_rgb(22_87_157/0.22)] hover:brightness-[1.04]",
        secondary: "bg-[var(--soft-blue)] text-[var(--main-dark)] border border-[var(--border)] hover:brightness-[0.98]",
        outline: "border border-[var(--border)] bg-white hover:bg-[var(--soft-blue)] hover:text-[var(--main-dark)]",
        ghost: "hover:bg-white hover:text-[var(--main-dark)]",
        destructive: "bg-destructive text-white hover:brightness-105",
      },
      size: {
        default: "h-[50px] px-5 py-2",
        sm: "h-9 px-3 text-xs",
        lg: "h-[50px] px-6 text-base",
        icon: "size-10 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)
