// Frame presets for the Frame tool's empty-selection panel, and where a new preset artboard lands.
import { placeNextBoard, type LayoutRect } from '../../shared/layout.ts';

export type Preset = { name: string; width: number; height: number };
export type Rect = LayoutRect;

export const PRESETS: { group: string; open: boolean; presets: Preset[] }[] = [
  { group: 'Phone', open: true, presets: [{ name: 'iPhone 16', width: 393, height: 852 }, { name: 'iPhone 16 Pro Max', width: 440, height: 956 }, { name: 'Android', width: 412, height: 917 }] },
  { group: 'Tablet', open: false, presets: [{ name: 'iPad mini', width: 744, height: 1133 }, { name: 'iPad Pro 11"', width: 834, height: 1194 }, { name: 'iPad Pro 13"', width: 1032, height: 1376 }] },
  { group: 'Desktop', open: true, presets: [{ name: 'Desktop', width: 1440, height: 1024 }, { name: 'MacBook Air', width: 1280, height: 832 }, { name: 'Full HD', width: 1920, height: 1080 }] },
  { group: 'Presentation', open: false, presets: [{ name: 'Slide 16:9', width: 1920, height: 1080 }, { name: 'Slide 4:3', width: 1024, height: 768 }] },
  { group: 'Social', open: false, presets: [{ name: 'Square post', width: 1080, height: 1080 }, { name: 'Portrait post', width: 1080, height: 1350 }, { name: 'Story', width: 1080, height: 1920 }] },
];

// Right of the rightmost artboard in the last visual row; the origin on an empty page.
export function placeBeside(artboards: Rect[], gap = 100, size?: { width?: number; height?: number }): { x: number; y: number } {
  return placeNextBoard(artboards, size, { gapX: gap });
}
