export const DOCUMENT_SUFFIX = '.chort';
export const LEGACY_DOCUMENT_SUFFIX = '.aiui';

const documentSuffix = /\.(chort|aiui)$/;
export const isDocumentPath = (path: string) => documentSuffix.test(path);
export const stripDocumentSuffix = (path: string) => path.replace(documentSuffix, '');
