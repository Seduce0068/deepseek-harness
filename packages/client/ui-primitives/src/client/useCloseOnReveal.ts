/**
 * Close an open popover when a resident Conversation body returns from hidden.
 *
 * React's Activity hides a kept subtree through an inline `display: none` on
 * an ancestor while it keeps the subtree's state. An observer inside the
 * subtree cannot see that hide: Activity destroys its effects before the
 * mutation observer callback runs. The cleanup still runs, so record the hide
 * there and close before the next paint when the subtree returns.
 */
import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * True when an inline `display: none` on the element or an ancestor hides it.
 * @param element - element under test.
 * @returns Whether the chain hides the element through an inline display style.
 */
export function isInlineStyleHidden(element: Element): boolean {
  for (let node: Element | null | undefined = element; node != null; node = node.parentElement) {
    if ((node as Partial<HTMLElement>).style?.display === 'none') return true
  }
  return false
}

/**
 * Close an open surface when its subtree returns from Activity's hidden mode.
 * @param open - whether the surface is showing.
 * @param setOpen - state setter invoked with false before the reveal paints.
 */
export function useCloseOnReveal(open: boolean, setOpen: (open: boolean) => void): void {
  const wasHidden = useRef(false)
  useEffect(() => () => { wasHidden.current = true }, [])
  useLayoutEffect(() => {
    if (!wasHidden.current) return
    wasHidden.current = false
    if (open) setOpen(false)
  }, [open, setOpen])
}
