export const DOCUMENT_SUFFIX = '.chort';
export const LEGACY_DOCUMENT_SUFFIX = '.aiui';

export const CODE_SUFFIX = '.chort-code';
export const isCodePath = (path: string) => path.endsWith(CODE_SUFFIX);
export const bundleSuffix = (path: string) => isCodePath(path) ? CODE_SUFFIX : DOCUMENT_SUFFIX;

const documentSuffix = /\.(chort-code|chort|aiui)$/;
export const isDocumentPath = (path: string) => documentSuffix.test(path);
export const stripDocumentSuffix = (path: string) => path.replace(documentSuffix, '');
