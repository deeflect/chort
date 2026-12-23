import type { ComponentProps, ReactNode } from 'react';
import { Image as ImageIcon, type LucideIcon } from 'lucide-react';
import './Tiles.css';

// Paint chip: a colour or gradient as `background`; an image layer shows the image icon; mixed is the split chip.
export function Swatch({ background, mixed, image, large, className = '' }: { background?: string; mixed?: boolean; image?: boolean; large?: boolean; className?: string }) {
  if (image) return <ImageIcon size={large ? 16 : 14} strokeWidth={1.5} className="swatch-image" aria-hidden />;
  return <span className={`swatch${large ? ' swatch-16' : ''}${mixed ? ' is-mixed' : ''} ${className}`} style={mixed ? undefined : { background }} aria-hidden />;
}

type ButtonProps = ComponentProps<'button'>;

// A swatch that opens its colour: the Swatch props, or children for another preview. It reaches 4px past the chip on every side.
export function SwatchButton({ label, background, mixed, image, large, children, className = '', ...props }: ButtonProps & { label: string; background?: string; mixed?: boolean; image?: boolean; large?: boolean; children?: ReactNode }) {
  return <button type="button" aria-label={label} className={`swatch-button interactive ${className}`} {...props}>
    {children ?? <Swatch background={background} mixed={mixed} image={image} large={large} />}
  </button>;
}

// The 20px icon button inside a field or a dense row (split sides, remove, open a menu). A 28px target is IconButton.
export function IconTile({ icon: Icon, label, pressed, className = '', ...props }: ButtonProps & { icon: LucideIcon; label: string; pressed?: boolean }) {
  return <button type="button" aria-label={label} aria-pressed={pressed} className={`icon-tile interactive${pressed ? ' is-pressed' : ''} ${className}`} {...props}>
    <Icon size={14} strokeWidth={1.5} aria-hidden />
  </button>;
}

// Stops a running agent; name who it stops ("Stop Claude"). In a .float-pill it grows to the rail's 28px round target.
export function StopButton({ label = 'Stop', className = '', ...props }: ButtonProps & { label?: string }) {
  return <button type="button" aria-label={label} className={`stop-button interactive ${className}`} {...props}><span aria-hidden /></button>;
}
