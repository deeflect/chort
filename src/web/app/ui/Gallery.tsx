import { Chips, Disclosures, GhostButtons, IconButtons, IconTiles, ItemRows, NavRows, PanelRows, PlainButtons, PrimaryButtons, QuietButtons, ResetRings, ShortcutButtons, StopButtons } from './gallery/buttons.tsx';
import { AgentMenus, ControlRails, EmptyStates, ResizeHandles, SettingsLines } from './gallery/components.tsx';
import { FieldButtons, Nudges, NumberFields, PreviewTiles, SearchFields, SelectTriggers, SwatchButtons, TextAreas, TextFields } from './gallery/fields.tsx';
import { Dialogs, MenuPreviews, Menus, Popovers, Submenus, Tooltips } from './gallery/overlays.tsx';
import { Whole } from './gallery/parts.tsx';
import { Checkboxes, SegmentedControls, SegmentedRows, Sliders, Swatches, Switches, TabStrips, ToggleGroups, WorkspaceModes } from './gallery/selection.tsx';
import { Glyphs, Keycaps, StateDots, WorkingOutlines } from './gallery/status.tsx';

// Dev page at /#gallery (main.tsx): every shared control in every state. Each section also mounts alone as a Chort element
// (design/system/manifest/10-elements.json).
export function Gallery() {
  return <Whole.Provider value><div className="gallery">
    <PrimaryButtons /><QuietButtons /><GhostButtons /><ShortcutButtons /><IconButtons /><IconTiles /><StopButtons /><Chips /><PlainButtons /><ItemRows /><ResetRings />
    <SegmentedControls />
    <SearchFields /><TextFields /><NumberFields /><TextAreas /><SelectTriggers /><FieldButtons /><SwatchButtons /><PreviewTiles />
    <Checkboxes /><Sliders /><Switches /><Swatches /><TabStrips /><SegmentedRows /><WorkspaceModes /><ToggleGroups />
    <NavRows /><PanelRows /><Disclosures /><ControlRails />
    <Menus /><MenuPreviews /><Submenus /><AgentMenus /><Popovers /><Dialogs /><Tooltips />
    <EmptyStates /><ResizeHandles /><Keycaps /><Nudges /><SettingsLines /><StateDots /><Glyphs /><WorkingOutlines />
  </div></Whole.Provider>;
}
