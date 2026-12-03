import { cloneElement, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { place } from './float.ts';

// Wraps one element; shows the label (and its hotkey, if any) below it on hover or keyboard focus.
export function Tooltip({ label, keys, children, gap = 4 }: { label: string; keys?: string; children: ReactElement<any>; gap?: number }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const timer = useRef(0);
  const tip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (anchor && tip.current) place(anchor, tip.current, gap, 'center'); }, [anchor, label, gap]);
  const show = (event: { currentTarget: Element }) => {
    const target = event.currentTarget;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAnchor(target.getBoundingClientRect()), 400);
  };
  const hide = () => { clearTimeout(timer.current); setAnchor(null); };
  const props = children.props;
  return <>
    {cloneElement(children, {
      onPointerEnter: (event: any) => { props.onPointerEnter?.(event); show(event); },
      onPointerLeave: (event: any) => { props.onPointerLeave?.(event); hide(); },
      onFocus: (event: any) => { props.onFocus?.(event); if (event.currentTarget.matches(':focus-visible')) { clearTimeout(timer.current); setAnchor(event.currentTarget.getBoundingClientRect()); } },
      onBlur: (event: any) => { props.onBlur?.(event); hide(); },
      onPointerDown: (event: any) => { props.onPointerDown?.(event); hide(); },
    })}
    {anchor && label && createPortal(<div ref={tip} className="tooltip" role="tooltip">{label}{keys && <span className="tooltip-keys mono">{keys}</span>}</div>, document.body)}
  </>;
}
