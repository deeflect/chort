import type { Doc } from './types.ts';
import type { Operation } from './ops.ts';

export function label(op: Operation, doc: Doc): string {
  switch (op.name) {
    case 'batch': return op.args.operations.length === 1 ? label(op.args.operations[0], doc) : `${op.args.operations.length} changes`;
    case 'insertNodes': return `Added ${op.args.nodes.length} layer${op.args.nodes.length === 1 ? '' : 's'}`;
    case 'replaceNodes': return `Replaced content in ${doc.nodes[op.args.target]?.name ?? op.args.target}`;
    case 'removeNodes': return `Deleted ${op.args.ids.length} layer${op.args.ids.length === 1 ? '' : 's'}`;
    case 'moveNodes': return `Moved ${op.args.ids.length} layer${op.args.ids.length === 1 ? '' : 's'}`;
    case 'duplicateNodes': return `Duplicated ${op.args.ids.length} layer${op.args.ids.length === 1 ? '' : 's'}`;
    case 'lockNodes': return `${op.args.locked ? 'Locked' : 'Unlocked'} ${op.args.ids.length} layer${op.args.ids.length === 1 ? '' : 's'}`;
    case 'groupNodes': return `Grouped ${op.args.ids.length} layer${op.args.ids.length === 1 ? '' : 's'}`;
    case 'setStyles': { const count = op.args.updates?.length ?? op.args.ids?.length ?? 0; return `Styled ${count} layer${count === 1 ? '' : 's'}`; }
    case 'setText': return `Edited ${doc.nodes[op.args.id]?.name ?? 'text'}`;
    case 'setSvg': return 'Edited vector';
    case 'setImage': return 'Edited image';
    case 'setDepth': return 'Edited 3D depth';
    case 'setVideo': return 'Edited video';
    case 'setShader': return 'Edited shader';
    case 'setMotion': return 'Edited motion';
    case 'renameNodes': return `Renamed ${op.args.ids.length} layer${op.args.ids.length === 1 ? '' : 's'}`;
    case 'setComponentProperty': return op.args.name ? `Defined property ${op.args.name}` : 'Removed component property';
    case 'createComponent': return `Created component ${doc.nodes[op.args.id]?.name ?? op.args.id}`;
    case 'insertInstance': return `Added instance of ${doc.nodes[op.args.component]?.name ?? op.args.component}`;
    case 'detachInstance': return `Detached ${op.args.ids.length} instance${op.args.ids.length === 1 ? '' : 's'}`;
    case 'editStates': return `Edited states of ${doc.nodes[op.args.id]?.name ?? op.args.id}`;
    case 'pickState': return op.args.state ? `Showed state ${op.args.state}` : 'Showed default state';
    case 'resetOverrides': return 'Reset overrides';
    case 'setTokens': return 'Updated tokens';
    case 'setTheme': return op.args.theme ? `Applied theme ${op.args.theme}` : 'Reset theme to default';
    case 'addPage': return `Added page ${op.args.name}`;
    case 'updatePage': return `Updated page ${doc.pages[op.args.id]?.name ?? op.args.id}`;
    case 'removePage': return `Deleted page ${doc.pages[op.args.id]?.name ?? op.args.id}`;
    case 'duplicatePage': return `Duplicated page ${doc.pages[op.args.id]?.name ?? op.args.id}`;
    case 'arrangePages': return 'Arranged pages';
    case 'moveToPage': return `${op.args.page === 'archive' ? 'Archived' : `Moved to ${doc.pages[op.args.page]?.name ?? op.args.page}:`} ${op.args.ids.length} board${op.args.ids.length === 1 ? '' : 's'}`;
    case 'setNote': return 'Edited note';
    case 'setGuides': { const before = (doc.pages[op.args.id] ?? doc.nodes[op.args.id])?.guides?.length ?? 0; return op.args.guides.length > before ? 'Added guide' : op.args.guides.length < before ? 'Removed guide' : 'Moved guide'; }
    case 'setGrids': return 'Changed layout grid';
    case 'setBrief': return 'Updated file brief';
    case 'setThumbnail': return op.args.nodeId ? `Set ${doc.nodes[op.args.nodeId]?.name ?? op.args.nodeId} as thumbnail` : 'Reset thumbnail';
    case 'setExports': return `Updated exports for ${doc.nodes[op.args.id]?.name ?? op.args.id}`;
    case 'addComment': return 'Added comment';
    case 'replyComment': return 'Replied to comment';
    case 'setCommentStatus': return `${op.args.status === 'resolved' ? 'Resolved' : 'Reopened'} comment`;
    case 'deleteComment': return 'Deleted comment';
    case 'restoreCheckpoint': return 'Restored checkpoint';
  }
}
