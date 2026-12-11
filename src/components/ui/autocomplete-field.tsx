import { useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Check, type LucideIcon } from "lucide-react"
import { FieldShell } from "@/components/ui/field-shell"
import { useAnchoredPopover } from "@/lib/use-anchored-popover"
import { cn } from "@/lib/utils"

/** Styled suggestions with free text entry; choosing an existing value is optional. */
export function AutocompleteField({ label, icon, value, onChange, placeholder, options }: {
  label: string
  icon?: LucideIcon
  value: string
  onChange: (value: string) => void
  placeholder?: string
  options: string[]
}) {
  const id = useId()
  const anchorRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [active, setActive] = useState(-1)
  const items = [...new Set(options)].filter((option) => option.toLocaleLowerCase("id-ID").includes(value.trim().toLocaleLowerCase("id-ID")))
  const open = focused && !dismissed && items.length > 0
  const { style, placement } = useAnchoredPopover(open, anchorRef, popoverRef)
  const choose = (index: number) => {
    if (items[index] === undefined) return
    onChange(items[index])
    setDismissed(true)
    setActive(-1)
  }
  const highlight = (index: number) => {
    setActive(index)
    const list = popoverRef.current?.querySelector<HTMLElement>(".listbox-options")
    const option = list?.querySelector<HTMLElement>(`[data-option-index="${index}"]`)
    if (list && option) {
      if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
      else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight
    }
  }
  return <div ref={anchorRef} className="relative min-w-0">
    <FieldShell label={label} icon={icon} hasValue={value.length > 0} focused={focused}>
      <input id={id} role="combobox" aria-label={label} aria-autocomplete="list" aria-expanded={open}
        aria-controls={open ? `${id}-listbox` : undefined}
        aria-activedescendant={open && active >= 0 ? `${id}-option-${active}` : undefined}
        autoComplete="off" value={value} placeholder={placeholder}
        className="w-full bg-transparent text-[15px] outline-none placeholder:text-[var(--placeholder)]"
        onFocus={() => { setFocused(true); setDismissed(false) }}
        onBlur={() => { setFocused(false); setActive(-1) }}
        onChange={(event) => { onChange(event.target.value); setDismissed(false); setActive(-1) }}
        onKeyDown={(event) => {
          if (event.key === "Escape") { setDismissed(true); setActive(-1) }
          else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && items.length) {
            event.preventDefault()
            setDismissed(false)
            highlight(event.key === "ArrowDown" ? Math.min(active + 1, items.length - 1) : Math.max(0, active - 1))
          } else if (event.key === "Enter" && open && active >= 0) { event.preventDefault(); choose(active) }
          else if (event.key === "Tab") setDismissed(true)
        }} />
    </FieldShell>
    {open && createPortal(<div ref={popoverRef} style={{ ...style, maxHeight: Math.min(280, Number(style.maxHeight ?? 280)) }} className={cn("listbox-popover", placement === "up" && "listbox-popover--up")}>
      <div id={`${id}-listbox`} role="listbox" aria-label={label} className="listbox-options">
        {items.map((item, index) => <div key={item} id={`${id}-option-${index}`} data-option-index={index} role="option" aria-selected={item === value}
          className={cn("listbox-option", active === index && "listbox-option--active", item === value && "listbox-option--selected")}
          onMouseDown={(event) => event.preventDefault()} onPointerMove={() => setActive(index)} onClick={() => choose(index)}>
          <span className="min-w-0 flex-1 truncate">{item}</span>{item === value && <Check className="size-4 shrink-0 text-[var(--brand-blue)]" aria-hidden="true" />}
        </div>)}
      </div>
    </div>, document.body)}
  </div>
}
