import { getCollection } from 'astro:content';

// Article URLs are /<folder>/<slug>, from src/content/articles/<folder>/<slug>.md
export const articles = async () => (await getCollection('articles')).map(entry => ({ ...entry, href: `/${entry.id}` }));
