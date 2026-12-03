import { renderToString } from 'react-dom/server';
import { Page } from './Page.tsx';

// One render for the prerender (site/build.mjs) and the test.
export const render = () => renderToString(<Page />);
